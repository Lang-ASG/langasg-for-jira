"""Kernel-check approval claims and three synthetic production-service replays."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "verification"
LEAN = ["lean", "+leanprover/lean4:v4.37.1"]
CLAIMS = (
    "approval_sources", "approved_observation", "approved_with_current_inputs",
    "common_discovery_cut", "stable_approval", "aba_witness", "late_witness", "approval_does_not_imply_ready",
    "ready_without_approval", "indistinguishable",
)
TRACES = ("stable", "aba", "late")


def run(command, cwd, **kwargs):
    result = subprocess.run(command, cwd=cwd, capture_output=True, text=True, **kwargs)
    if result.returncode or result.stderr:
        raise SystemExit(f"{command} failed\n{result.stdout}{result.stderr}")
    return result.stdout


def unique_object(entries):
    obj = dict(entries)
    if len(obj) != len(entries):
        raise ValueError("duplicate key in replay data")
    return obj


def bits(values, count):
    if type(values) is not list or len(values) != count or any(type(v) is not bool for v in values):
        raise ValueError(f"expected {count} boolean measurements")
    return ["true" if v else "false" for v in values]


def pair(values):
    return "(" + ", ".join(bits(values, 2)) + ")"


def replay_claims():
    raw = run(["node", "--import", "tsx", "verification/boundary.ts"], ROOT)
    data = json.loads(raw, object_pairs_hook=unique_object)
    if type(data) is not dict or set(data) != set(TRACES):
        raise ValueError("expected exactly the stable, aba and late traces")
    claims = {}
    for name in TRACES:
        item = data[name]
        if type(item) is not dict or set(item) != {"states", "reads", "approved", "readyNow"}:
            raise ValueError(f"missing or unexpected field in {name}")
        states, reads = item["states"], item["reads"]
        if type(states) is not list or len(states) != 8:
            raise ValueError(f"expected eight states in {name}")
        bits(reads, 4)
        claims[f"{name}_states"] = f"{name}.states = [{', '.join(map(pair, states))}]"
        claims[f"{name}_reads"] = f"{name}.reads = ({pair(reads[:2])}, {pair(reads[2:])})"
        outcome = pair([item["approved"], item["readyNow"]])
        claims[f"{name}_outcome"] = f"{name}.outcome = {outcome}"
    return claims


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="retain the successfully checked Replay.lean here")
    args = parser.parse_args()
    measured = replay_claims()
    with tempfile.TemporaryDirectory(prefix="langasg-boundary-") as tmp:
        work = Path(tmp)
        env = {**os.environ, "LEAN_PATH": tmp}
        for module in ("Voting", "LangASG", "ApprovalBoundary"):
            shutil.copyfile(MODELS / f"{module}.lean", work / f"{module}.lean")
            report = run([*LEAN, "-o", f"{module}.olean", f"{module}.lean"], work, env=env)
            if not report or any(not line.endswith("does not depend on any axioms")
                                 for line in report.splitlines()):
                raise SystemExit(f"unexpected Lean report for {module}\n{report}")

        # Import the freshly built module. Check every named claim again, plus
        # the equations generated only from the measured boolean values.
        source = ["import ApprovalBoundary", "open ApprovalBoundary", "namespace Replay"]
        names = [f"ApprovalBoundary.{name}" for name in CLAIMS]
        for name, equation in measured.items():
            source.append(f"theorem {name} : {equation} := rfl")
            names.append(f"Replay.{name}")
        source.append("end Replay")
        source.extend(f"#print axioms {name}" for name in names)
        (work / "Replay.lean").write_text("\n".join(source) + "\n")
        report = run([*LEAN, "Replay.lean"], work, env=env)
        expected = [f"'{name}' does not depend on any axioms" for name in names]
        if report.splitlines() != expected:
            raise SystemExit(f"missing or unexpected axiom reports\n{report}")
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(work / "Replay.lean", args.output)
        print(report, end="")
    print(f"{len(CLAIMS)} approval theorems and {len(measured)} equations from "
          f"{len(TRACES)} TypeScript traces checked without axioms.")


if __name__ == "__main__":
    main()
