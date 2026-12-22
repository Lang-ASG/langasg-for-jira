"""Offline verification of one frozen voting candidate. No installation or deployment."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
V = Path("verification/voting")
SPEC = json.loads((HERE / "claims.json").read_text())
CLAIMS = SPEC["claims"]
MANIFEST = HERE / "manifest.json"
LEAN = ["lean", "+leanprover/lean4:v4.37.1"]
TESTS = [f"tests/{s}.test.ts" for s in CLAIMS["Regression"]["suites"]]
TSC = ["node", str(ROOT / "node_modules/typescript/bin/tsc"), "--target", "ES2022", "--module", "commonjs",
       "--strict", "--skipLibCheck", "--esModuleInterop", "--resolveJsonModule", "--types", "node"]
VERIFIERS = {
    "lean": [], "bridge": [V / "observations.ts"], "replay": [V / "races.ts", V / "repair.patch"],
    "boundary": [Path("scripts/check-boundary.py"), Path("verification/boundary.ts"),
                 Path("verification/LangASG.lean")],
    "freshness": [Path("scripts/check-freshness.py")],
    "regression": list(map(Path, TESTS)), "compare": []
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()


def save(path, obj):
    path.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n")


def snapshot(root):
    paths = [Path(p) for p in ["package.json", "package-lock.json", "tsconfig.json", "manifest.yml",
             "tests/fixtures/LangASG-acceptance.json", "tests/review-store.ts", "tests/jira-fixture.ts",
             *TESTS, "verification/voting/check.py", "verification/voting/claims.json"]]
    paths += [p.relative_to(root) for p in (root / "src").rglob("*.ts")]
    paths += [Path(c["source"]) for c in CLAIMS.values() if "source" in c]
    paths += [f for group in VERIFIERS.values() for f in group]
    return {"schema_version": "1.0", "files": [
        {"path": str(p), "sha256": digest((root / p).read_bytes())} for p in sorted(set(paths))]}


class Block(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Block(message)


def execute(wd, cmd):
    r = subprocess.run(cmd, cwd=wd, text=True, capture_output=True, timeout=100,
                       env={**os.environ, "TZ": "UTC", "FORCE_COLOR": "0", "NODE_OPTIONS": "", "LEAN_PATH": ""})
    if r.returncode < 0:
        raise OSError(f"{cmd[0]} terminated by signal {-r.returncode}")
    require(r.returncode == 0 and not r.stderr.strip(),
            f"VERIFIER_FAILURE {cmd} exit={r.returncode} {r.stderr} {r.stdout[-3500:]}")
    return r.stdout


def toolchain():
    versions = {"os": platform.platform(), "python": platform.python_version(),
                "node": execute(ROOT, ["node", "-v"]).strip(),
                "lean": execute(ROOT, [*LEAN, "--version"]).strip(),
                "patch": execute(ROOT, ["patch", "--version"]).splitlines()[0]}
    lock = json.loads((ROOT / "package-lock.json").read_text())["packages"]
    for name in ("typescript", "@forge/api", "@forge/kvs", "z3-solver", "@types/node", "tsx"):
        key = "node_modules/" + name
        versions[name] = json.loads((ROOT / key / "package.json").read_text())["version"]
        require(versions[name] == lock[key]["version"], "UNDECLARED_DEPENDENCY " + name)
    require("version 4.37.1," in versions["lean"], "UNDECLARED_DEPENDENCY lean")
    return versions


def check_proof(wd, filename, claim):
    text = (wd / filename).read_text()
    names = re.findall(r"^theorem (\w+)", text, re.M)
    expected = claim["theorems"]
    require([n.split(".")[1] for n in expected] == names and len(names) == len(set(names)),
            "UNMAPPED_IMPLEMENTATION_OBJECT " + filename)
    log = execute(wd, [*LEAN, filename])
    require(log.splitlines() == [f"'{name}' does not depend on any axioms" for name in expected],
            "VERIFIER_FAILURE " + log)
    return log.splitlines()


def bridge(wd, claim, output):
    rows = execute(wd, ["node", "build/verification/voting/observations.js"])
    header, *lines = rows.splitlines()
    require(header == "open Voting", "VERIFIER_FAILURE observation header")
    counts, keys = Counter(), set()
    for line in lines:
        row = re.fullmatch(r"example : (.+) = (.+) := by rfl -- (\w+)", line)
        require(row, "NON_MECHANICAL_CORRESPONDENCE " + line)
        lhs, _, kind = row.groups()
        counts[kind] += 1
        require((kind, lhs) not in keys, "AMBIGUOUS_CORRESPONDENCE " + lhs)
        keys.add((kind, lhs))
    require(counts == claim["rows"], "UNMAPPED_IMPLEMENTATION_OBJECT " + str(counts))
    source = (wd / CLAIMS["Voting"]["source"]).read_text() + "\n" + rows
    (wd / "Equations.lean").write_text(source)
    check_proof(wd, "Equations.lean", CLAIMS["Voting"])
    if output:
        (output / "Equations.lean").write_text(source)
    return {"rows": counts, "artifact": "Equations.lean", "sha256": digest(source.encode())}


def schedules(wd, claim):
    # Reverse the exact repair only inside an isolated copy. A digest check
    # prevents an approximate patch or an unrelated original from qualifying.
    old = wd / "baseline"
    shutil.copytree(wd / "src", old / "src")
    for path in ["tests/review-store.ts", "verification/voting/races.ts"]:
        (old / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(wd / path, old / path)
    execute(old, ["patch", "--batch", "--reverse", "--fuzz=0", "-p0", "-i", str(wd / V / "repair.patch")])
    for name, sha in claim["original"].items():
        require(digest((old / f"src/review/{name}.ts").read_bytes()) == sha, "WITNESS_INVALID " + name)
    execute(old, TSC + ["--outDir", "build", "verification/voting/races.ts"])
    results = {}
    for side, directory in [("before", old), ("after", wd)]:
        results[side] = json.loads(execute(directory, ["node", "build/verification/voting/races.js"]))
        require(results[side] == claim[side], "WITNESS_INVALID " + str(results))
    return results


def boundary(wd, claim, output):
    generated = wd / "Replay.lean"
    log = execute(wd, [sys.executable, "scripts/check-boundary.py", "--output", str(generated)])
    source = (wd / claim["source"]).read_text()
    names = ["ApprovalBoundary." + name for name in re.findall(r"^theorem (\w+)", source, re.M)]
    require(names == claim["theorems"] and len(set(names)) == len(names), "UNMAPPED_IMPLEMENTATION_OBJECT boundary")
    replay = generated.read_text()
    rows = ["Replay." + name for name in re.findall(r"^theorem (\w+) : .+ := rfl$", replay, re.M)]
    require(rows == claim["equations"], "NON_MECHANICAL_CORRESPONDENCE approval replays")
    expected = [f"'{name}' does not depend on any axioms" for name in names + rows]
    expected.append("10 approval theorems and 9 equations from 3 TypeScript traces checked without axioms.")
    require(log.splitlines() == expected, "VERIFIER_FAILURE " + log)
    if output:
        shutil.copyfile(generated, output / generated.name)
    return {"axiom_reports": expected[:-1], "artifact": generated.name, "sha256": digest(generated.read_bytes())}


def freshness(wd, claim):
    source = (wd / claim["source"]).read_text()
    names = []
    for ns in ("Audit", "ReviewFreshness"):
        body = source.split("namespace " + ns + "\n", 1)[-1].split("end " + ns, 1)[0]
        names.extend(ns + "." + n for n in re.findall(r"^theorem (\w+)", body, re.M))
    require(names == claim["theorems"] and len(set(names)) == 17, "UNMAPPED_IMPLEMENTATION_OBJECT freshness")
    log = execute(wd, [sys.executable, "scripts/check-freshness.py"])
    expected = [f"'{name}' does not depend on any axioms" for name in names]
    expected.append("4 audit countermodels and 13 freshness theorems checked without axioms.")
    require(log.splitlines() == expected, "VERIFIER_FAILURE " + log)
    return {"axiom_reports": expected[:-1]}


def regression(wd):
    tests = [str(Path("build") / Path(t).with_suffix(".js")) for t in TESTS]
    log = execute(wd, ["node", "--test", "--test-reporter=tap", *tests])
    control = "# Z3 blind review mismatch unsat over 1521 observation pairs, private receipt control sat"
    for check in ("# tests 99", "# pass 99", "# fail 0", "# cancelled 0", "# skipped 0", "# todo 0", control):
        require(check in log.splitlines(), "VERIFIER_FAILURE " + check)
    require("Warning:" not in log, "VERIFIER_FAILURE test warning")
    return {"tap": sorted(s for s in log.splitlines() if s.startswith("ok ")), "control": control}


def build(wd, frozen, output=None):
    for item in frozen["files"]:
        dst = wd / item["path"]
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / item["path"], dst)
    (wd / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
    require(snapshot(wd) == frozen, "INPUT_MUTATION")
    execute(wd, TSC + ["--outDir", "build", "verification/voting/observations.ts",
                       "verification/voting/races.ts", "verification/boundary.ts", *TESTS])
    results = {}
    for name, claim in CLAIMS.items():
        verifier = claim["verifier"]
        if verifier == "lean":
            results[name] = check_proof(wd, claim["source"], claim)
        elif verifier == "bridge":
            results[name] = bridge(wd, claim, output)
        elif verifier == "replay":
            results[name] = schedules(wd, claim)
        elif verifier == "boundary":
            results[name] = boundary(wd, claim, output)
        elif verifier == "freshness":
            results[name] = freshness(wd, claim)
        elif verifier == "regression":
            results[name] = regression(wd)
        else:
            require(name == "Rebuild" and verifier == "compare", "VERIFIER_NOT_RUN " + name)
    hashes = {str(p.relative_to(wd)): digest(p.read_bytes())
              for tree in [wd / "build", wd / "baseline/build"] for p in tree.rglob("*") if p.is_file()}
    require(snapshot(wd) == frozen and hashes, "INPUT_MUTATION")
    return {"artifacts": hashes, "claims": results}


def verify(out):
    frozen = json.loads(MANIFEST.read_text())
    root = digest(canonical(frozen))
    files = {i["path"]: i["sha256"] for i in frozen["files"]}
    report = {"closure_id": SPEC["closure_id"], "schema_version": "1.0", "input_root_hash": root,
              "timestamp": datetime.now(timezone.utc).isoformat(), "status": "BLOCKED",
              "blocking_reasons": [], "infrastructure_errors": [], "builds": {"required": 2, "passed": 0},
              "decision": {"valid_states": ["VERIFIED", "BLOCKED", "INFRASTRUCTURE_FAILURE"],
                           "manual_override_allowed": False},
              "claims": {"total": len(CLAIMS), "passed": 0, "blocked": 0, "unresolved": len(CLAIMS)},
              "closure_boundary": {"trusted_surface": SPEC["tcb"], "excluded_surface": SPEC["excluded"],
                                   "verified_surface": [],
                                   "interpretation": "Only the frozen finite claims under the stated trust assumptions."}}
    operation = "input verification"
    try:
        require(frozen == snapshot(ROOT), "INPUT_MUTATION")
        require(SPEC["required_clean_builds"] == 2 and SPEC["determinism"], "CLAIM_MUTATION")
        env = toolchain()
        registry = {}
        for verifier, sources in VERIFIERS.items():
            impl = {str(p): files[str(p)] for p in [V / "check.py", *sources]}
            registry[verifier] = {"files": impl, "sha256": digest(canonical(impl)),
                                  "classes": sorted({c["class"] for c in CLAIMS.values() if c["verifier"] == verifier}),
                                  "exit_codes": {"pass": 0, "block": 1, "infrastructure_failure": 2}}
        save(out / "registry.json", registry)
        runs = []
        for operation in ("verification", "clean-A", "clean-B"):
            print(operation, root[:16], flush=True)
            with tempfile.TemporaryDirectory(prefix="langasg-voting-") as temp:
                result = build(Path(temp), frozen, out if not runs else None)
            runs.append(digest(canonical(result)))
            if len(runs) > 1:
                report["builds"]["passed"] += 1
            require(len(set(runs)) == 1, "NONDETERMINISM")
        require(snapshot(ROOT) == frozen, "INPUT_MUTATION")
        operation = "provenance"
        results = result["claims"]
        results["Rebuild"] = {"digests": runs, "compiled": result["artifacts"]}
        require(set(results) == set(CLAIMS), "ORPHAN_CLAIM")
        evidence, provenance = {}, {}
        for name, c in CLAIMS.items():
            vid = c["verifier"]
            require(all(d in evidence for d in c.get("requires", [])), "UNDECLARED_DEPENDENCY " + name)
            evidence[name] = {"claim_id": name, "closure_id": SPEC["closure_id"], "input_root_hash": root,
                              "execution_environment": env, "verifier_id": vid, "verifier_hash": registry[vid]["sha256"],
                              "exit_code": 0, "status": "PASS", "raw_result": results[name]}
            provenance[name] = {"public_claim": c["statement"], "class": c["class"], "claim_id": name,
                                "evidence": "evidence.json#/" + name, "verifier": "registry.json#/" + vid,
                                "inputs": "manifest.json", "trusted_dependencies": sorted(SPEC["tcb"]),
                                "verified_dependencies": c.get("requires", [])}
        save(out / "evidence.json", evidence)
        save(out / "provenance.json", provenance)
        save(out / "manifest.json", frozen)
        save(out / "claims.json", SPEC)
        n = sum(results["Bridge"]["rows"].values()) + len(CLAIMS["ApprovalBoundary"]["equations"])
        total = len(CLAIMS)
        report.update(status="VERIFIED", claims=dict(total=total, passed=total, blocked=0, unresolved=0),
                      correspondence=dict(required_objects=n, mapped_objects=n, unmapped_objects=0, ambiguous_objects=0),
                      witnesses=dict(required=3, valid=3, invalid=0, unit="paired before/after schedules"),
                      determinism=dict(required=True, status="PASS", digests=runs),
                      provenance=dict(public_claims=total, fully_bound=total, orphan_claims=0),
                      dependencies=dict(verified=list(results), trusted=list(SPEC["tcb"]), undeclared=[]),
                      theorems=sum(len(c.get("theorems", [])) for c in CLAIMS.values()))
        report["closure_boundary"]["verified_surface"] = [c["class"] + " " + c["statement"] for c in CLAIMS.values()]
        report["bindings"] = {p.name: digest(p.read_bytes()) for p in out.iterdir() if p.is_file()}
    except (OSError, subprocess.TimeoutExpired) as e:
        report["status"] = "INFRASTRUCTURE_FAILURE"
        report["infrastructure_errors"].append({"operation": operation, "message": str(e)})
    except (Block, ValueError, KeyError) as e:
        report["blocking_reasons"].append({"operation": operation, "message": str(e)})
        report["claims"].update(blocked=len(CLAIMS), unresolved=0)
    save(out / "closure-report.json", report)
    print(report["status"], out / "closure-report.json", report["blocking_reasons"], report["infrastructure_errors"])
    return {"VERIFIED": 0, "BLOCKED": 1, "INFRASTRUCTURE_FAILURE": 2}[report["status"]]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--freeze", action="store_true", help="Initialize a new candidate. Never overwrite a frozen manifest.")
    parser.add_argument("--output", type=Path, help="New directory for evidence. Defaults to a fresh temporary directory.")
    args = parser.parse_args()
    if args.freeze:
        with MANIFEST.open("xb") as file:
            file.write(canonical(snapshot(ROOT)))
    else:
        if args.output:
            args.output.mkdir(parents=True, exist_ok=False)
        sys.exit(verify(args.output or Path(tempfile.mkdtemp(prefix="langasg-evidence-"))))
