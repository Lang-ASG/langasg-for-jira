"""Build the LangASG release from the reviewed inputs and a fresh npm run build."""
import argparse
import hashlib
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
NAME = "LangASG-Forge"
VOTING = "verification/voting"
RECORD = f"{VOTING}/verified-r5"

# Keep local credentials, recordings, test output and historical ZIPs out.
# Always regenerate checksums from the selected files, even on a repack.
REQUIRED = """
.gitignore .github/workflows/verification.yml README.md manifest.yml
package.json package-lock.json tsconfig.json
playwright.config.ts assets/logo.svg skills/release-readiness-triage/SKILL.md
docs/acceptance.md docs/astra-workflows.json docs/checkout.png
docs/live-verification.md docs/mcp-skill.md docs/verification.txt
docs/ci.md docs/scan-consistency.md docs/field-test.md docs/release.md .gitattributes
docs/release-evidence/6037e75178c0/clean-extraction.txt
e2e/two-reviewers.spec.ts e2e/approval-ui-audit.spec.ts tests/audit-messages.mjs
scripts/check-freshness.py verification/ReviewFreshness.lean docs/review-freshness.md docs/hardening.md
scripts/forge-local.cjs scripts/package-release.py scripts/validate.cjs
tests/fixtures/LangASG-acceptance.json tests/manifest.test.ts e2e/planner.spec.ts
ui/index.html ui/styles.css ui/vite.config.mts ui/dist/index.html
ui/dist/third-party-notices.md
verification/ApprovalBoundary.lean verification/boundary.ts scripts/check-boundary.py docs/approval-boundary.md
verification/LangASG.lean verification/z3.ts verification/voting/README.md
verification/voting/manifest.json
tests/scan-validation.test.ts tests/scan-consistency.test.ts tests/scan-ballot.test.ts
""".split()
REQUIRED += [f"{RECORD}/{name}" for name in (
    "closure-report.json", "claims.json", "evidence.json", "manifest.json",
    "provenance.json", "registry.json", "Equations.lean", "Replay.lean",
)]
PATTERNS = """
.github/workflows/*.yml .github/workflows/*.yaml
e2e/*.spec.ts
scripts/ci.sh scripts/ci.cjs scripts/ci.py scripts/ci.mjs scripts/validate*.cjs
src/**/*.ts tests/*.ts tests/astra-*.mjs ui/*.tsx
ui/dist/assets/index-*.js ui/dist/assets/index-*.css ui/dist/assets/inter-*.woff2
verification/*.lean verification/voting/*.ts verification/voting/check.py
verification/voting/claims.json verification/voting/repair.patch
""".split()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check_voting(files):
    """Keep the recorded proof and its exact input bytes together."""
    manifest = files[f"{VOTING}/manifest.json"]
    report = json.loads(files[f"{RECORD}/closure-report.json"])
    if report["status"] != "VERIFIED" or sha(manifest) != report["input_root_hash"]:
        raise SystemExit("The voting manifest does not match the recorded verification.")
    frozen = json.loads(manifest)["files"]
    expected = {row["path"]: row["sha256"] for row in frozen}
    for path in files:
        if path.startswith("src/") and path not in expected:
            raise SystemExit(f"Unverified application source: {path}")
    expected.update({f"{RECORD}/{name}": value for name, value in report["bindings"].items()})
    for path, value in expected.items():
        if path not in files or sha(files[path]) != value:
            raise SystemExit(f"Missing or changed voting input or evidence: {path}")


def snapshot():
    paths = {ROOT / name for name in REQUIRED}
    for pattern in PATTERNS:
        paths.update(p for p in ROOT.glob(pattern) if not p.name.startswith("."))
    files = {}
    for path in sorted(paths):
        if not path.is_file() or path.resolve() != path:
            raise SystemExit(f"Missing or unsafe release file: {path}")
        files[path.relative_to(ROOT).as_posix()] = path.read_bytes()
    check_voting(files)
    files["docs/SHA256SUMS"] = "".join(
        f"{sha(files[path])}  {path}\n" for path in sorted(files)
    ).encode()
    return files


def package(output):
    if output.suffix != ".zip":
        raise SystemExit("Choose a .zip output file.")
    files = snapshot()
    # Normalize timestamps, ordering and POSIX modes even on exFAT checkouts.
    with NamedTemporaryFile(dir=output.parent, delete=False) as tmp:
        temp = Path(tmp.name)
    try:
        with ZipFile(temp, "w") as archive:
            for path in sorted(files):
                info = ZipInfo(f"{NAME}/{path}", (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (0o100755 if path.endswith(".sh") else 0o100644) << 16
                archive.writestr(info, files[path], compress_type=ZIP_DEFLATED, compresslevel=9)
        temp.replace(output)
    finally:
        temp.unlink(missing_ok=True)
    print(f"{sha(output.read_bytes())}  {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / f"{NAME}.zip")
    package(parser.parse_args().output)
