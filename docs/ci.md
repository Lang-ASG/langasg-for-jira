# Regression checks

View [the hosted runs](https://github.com/Lang-ASG/langasg-for-jira/actions/workflows/verification.yml) for each commit. The [GitHub Actions workflow](../.github/workflows/verification.yml) runs on pushes, pull requests and manual dispatch. It needs the project at the repository root, with the workflow and frozen inputs tracked. The job has read access to repository contents and runs on Ubuntu 24.04. It uses synthetic fixtures throughout. It requires no Atlassian or model credentials and performs no deployment.

## Reproduce locally

Use Node 24.24.0, npm, Python 3.10 or later, GNU patch and Elan. Keep port 4183 free and use a temporary filesystem that supports symbolic links. On a fresh Linux host the Playwright system dependencies may need administrator privileges. Omit `--with-deps` if they are already present.

```sh
set -e
export TZ=UTC
unset NO_COLOR
elan toolchain install leanprover/lean4:v4.37.1
npm ci --include=dev --no-audit --no-fund
npm run check
npm run check:forge
npm run verify:lean
npm run verify:voting
npx --no-install playwright install --with-deps chromium --only-shell
npm run test:ui
```

## What a passing run covers

- Type checking, all Node test files, local MCP sessions, Z3 checks, a fresh UI build, manifest validation and local Forge lint and bundling.
- Planner and [approval boundary proofs](approval-boundary.md) in Lean, [review freshness](review-freshness.md) and [frozen voting verification](../verification/voting/README.md). The voting runner checks the input hashes, proves the voting claims, compares TypeScript observations to Lean and replays the three red-team schedules against both the reconstructed original and repaired services. It checks determinism across two additional clean builds. All reconstruction takes place in temporary directories.
- Playwright tests against the built application served on loopback in headless Chromium.
- Release file selection, SHA-256 checks and a byte-for-byte repack of an extracted archive. A separate clean installation and rebuild is recorded for the delivered ZIP.

The voting job writes fresh evidence to the runner's temporary directory. Download the `voting-<commit>-<attempt>` artifact within 14 days and open `closure-report.json` for the input root, result and any blocking reasons. A failed verification fails the job even when the artifact uploads successfully. Local verification prints its own report path. The runner treats verifier warnings as failures, so the workflow clears `NO_COLOR` to avoid conflicting with the verifier's explicit colour setting.

If the runner reports `INPUT_MUTATION`, compare the changed files to the [frozen manifest](../verification/voting/manifest.json). Preserve the recorded candidate and use a separately identified candidate for intended changes. CI never freezes or accepts new inputs automatically.

The [installed-site checklist](acceptance.md#installed-site-acceptance-checklist), hosted Rovo and MCP tests and optional paid Astra sessions require separate evidence.
