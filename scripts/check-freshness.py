"""Check the original audit witnesses and the v2.2.1 review guard in a fresh Lean workspace."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

MODELS = Path(__file__).resolve().parents[1] / "verification"
LEAN = ["lean", "+leanprover/lean4:v4.37.1"]
AUDIT = (
    "no_common_instant", "hidden_branch", "same_revision_opposite_outcomes", "absent_confirmation",
)
FRESHNESS = (
    "newest_only", "superseded_ignored", "failure_clears", "transit_expiry",
    "round_change_visible", "outcome_change_visible", "opposite_rounds_visible",
    "scan_unverified", "receipt_unverified", "guard_preserves_admission",
    "guard_rejects_expired", "guard_binds_round", "guard_witness",
)


def run(work, *args):
    result = subprocess.run(
        [*LEAN, *args], cwd=work, env={**os.environ, "LEAN_PATH": str(work)},
        text=True, capture_output=True,
    )
    if result.returncode or result.stderr:
        raise SystemExit(f"Lean failed for {args[-1]}\n{result.stdout}{result.stderr}")
    return result.stdout.splitlines()


def main():
    names = [f"Audit.{name}" for name in AUDIT] + [f"ReviewFreshness.{name}" for name in FRESHNESS]
    expected = [f"'{name}' does not depend on any axioms" for name in names]
    with tempfile.TemporaryDirectory(prefix="langasg-freshness-") as tmp:
        work = Path(tmp)
        for module in ("Voting", "LangASG", "ApprovalBoundary", "ReviewFreshness"):
            source = f"{module}.lean"
            shutil.copyfile(MODELS / source, work / source)
            lines = run(work, "-o", f"{module}.olean", source)
            if not lines or any(not line.endswith("does not depend on any axioms") for line in lines):
                raise SystemExit(f"Unexpected Lean report for {module}\n" + "\n".join(lines))
            if module == "ReviewFreshness" and lines != expected:
                raise SystemExit("Unexpected freshness claims\n" + "\n".join(lines))

        # Resolve every declaration again from the imported object file.
        checks = ["import ReviewFreshness", *(f"#print axioms {name}" for name in names)]
        (work / "Check.lean").write_text("\n".join(checks) + "\n")
        report = run(work, "Check.lean")
        if report != expected:
            raise SystemExit("Missing or unexpected axiom reports\n" + "\n".join(report))
        print("\n".join(report))
    print(f"{len(AUDIT)} audit countermodels and {len(FRESHNESS)} freshness theorems checked without axioms.")


if __name__ == "__main__":
    main()
