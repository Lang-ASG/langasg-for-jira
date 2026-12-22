# LangASG for Jira release record

## LangASG v2.2.1 · December 22, 2026

Production 2.3.0 and development 2.7.0 use the same Forge build, `langasg-c9f2e5fd1cff`. The GitHub release is v2.2.1. The Forge versions are assigned per environment.

[Seven audit cases](hardening.md) cover stale browser responses, conflicting Jira observations, selected scope, non-simultaneous evidence, round changes, expired confirmations and unsupported agent statements. A joint approval describes an observed revision. Current readiness remains unverified. Review policy v4 excludes earlier decisions. Voting stayed off in both environments.

### Verification for v2.2.1

- The 48 application and build checksum lines selected by the command below hash to `c9f2e5fd1cff182b1eab1d258de6168b69fa4066fc5a667dce1a3f1b7f86bb40`. A clean extraction installed locked dependencies with Node 24.24.0, rebuilt the UI identically and reproduced the archive byte for byte. All 131 file checks passed before and after testing. Only this deployment record changed for the final ZIP.
- TypeScript, 213 Node tests, 19 core Z3 queries, 36 Chromium tests and Forge bundle checks passed. The 20 Chromium audit cases also passed three repetitions each, 60 runs in all. The offline agent checks use real local handlers and constructed messages.
- [Frozen verification r5](../verification/voting/verified-r5/closure-report.json) passed all ten claim groups with identical outputs across three runs. It covers 67 axiom-free theorems, 818 equations and three pairs of before and after race schedules. The [review freshness model](review-freshness.md) contributes four counterexamples and thirteen new theorems to those totals. The planner has eight further theorems.
- Forge lint passed in both environments. All three installations were up to date. The app ID, installer and permissions stayed the same.

### Read-only checks on the demo site

| Surface | Forge version | Deployment UTC | LRD-4 revision prefix | Issue + catalog reads | Jira time | Planning |
| --- | --- | --- | --- | --- | --- | --- |
| Development issue panel | 2.7.0 | 18:47:00 | `53c4b6282f` | 8 + 2 | 1442 ms | 2 ms |
| Production global page | 2.3.0 | 18:48:09 | `025b1ee82a` | 8 + 2 | 1240 ms | 3 ms |

These individual observations include installation-specific revisions. Both planners picked LRD-1 with ten logical checks, four evaluations and six reuses. Simulating completion freed LRD-2 and LRD-3 together while the review gate stayed closed. Reset and Refresh restored the plan. The production checkout example showed the shared blocker, both branches and the split rehearsal.

The checks did not change Jira or record votes. Two-account live voting, hosted erasure and installation by an independent administrator remain unverified. The hosted Rovo and remote MCP demonstrations predate this update.

## Previous release · Production 2.2.0

December 22, 2026. A saved decision is a receipt for one observed revision. **Use Analyze or Refresh to check again before acting.** The app withholds a release recommendation on the receipt and keeps a replacement round’s decisions separate. Release tools label current readiness as unverified. Review policy v3 requires new decisions for any older rounds. Live voting remains off.

The [scanner](scan-consistency.md) compares the total and a bounded page of change IDs on each issue read. It validates the link mapping before the second issue pass. The existing guards remain in force, including 12 issues, eight direct blockers per issue, four concurrent reads, 24 issue requests plus two catalog requests, 15 seconds including planning and 64 logical checks per reviewer before reuse. Each issue response must fit 1 MiB before parsing and the page must fit 100 entries. The scanner never paginates history or retries automatically. Casting a vote triggers no follow-up scan.

### Verification for 2.2.0

The 47 application and build checksum lines selected by the command below hash to `8546373be9eb219834e11c3ab964fae0821397715b5137a3658b844d4ca76e23`. The clean archive produced Forge build `langasg-8546373be9eb`. The release record was updated after the checks.

- A clean installation with Node 24.24.0 passed type checking, 171 Node tests, 19 core Z3 queries, 16 Chromium tests and manifest validation. Local Forge lint produced zero warnings and all eight handlers bundled. Authenticated lint passed for both environments.
- Lean checked eight planner theorems. [Voting verification r3](https://github.com/Lang-ASG/langasg-for-jira/blob/v2.2.0/verification/voting/verified-r3/closure-report.json) checked nine claim groups with 50 named theorems, 818 equations, 68 focused tests, three paired race replays and two clean rebuilds. Its 47 frozen inputs have root `4c9249c02451da6d64b09657b5ca62ff5cdcaa95e1e7d1a9c4dd4f7c32e37a68`.
- Those totals include the [approval boundary](approval-boundary.md) with ten named theorems and nine replay equations. Two distinct authorized approvals establish clearance on the observed revision. The service can see identical reads in a stable run, a run where the blockers are never clear together, and a run with a change immediately before the ballot write. A common observation instant requires additional assumptions.
- All 121 packaged file hashes matched before and after the clean checks. The UI rebuilt identically and the candidate ZIP repacked byte for byte.

### Read-only checks on the demo site

Forge recorded successful deployments of the same tag. All three installations were up to date. Both environments had no variables before and after deployment. The app ID, requested scopes and installation URL are unchanged. The installer opened with the LangASG name and privacy and support links.

| Surface | Version | Forge UTC | LRD-4 revision prefix | Issue + catalog reads | Jira time | Planning |
| --- | --- | --- | --- | --- | --- | --- |
| Development issue panel | 2.6.0 | 17:50:18 | `00a49a4512` | 8 + 2 | 1,212 ms | 2 ms |
| Production global page | 2.2.0 | 17:51:30 | `3ff941aaff` | 8 + 2 | 1,205 ms | 3 ms |

These are individual observations. The installation is part of each revision. Both planners selected LRD-1 and reported ten logical checks, four evaluations and six reuses. In each environment, simulating completion freed LRD-2 and LRD-3 and left review closed. Reset and Refresh restored the original plan and reported no changes. The production checkout example freed PAY-40 and PAY-41, and the rehearsal retained the split that unsafe reuse erased.

No live Jira edits or ballots were needed. The counterexamples use synthetic data. The recorded Rovo and remote MCP demos predate this version. A separate installation by an external administrator, two-account live voting and hosted erasure remain unverified.

## Previous release · Production 2.1.0 · December 22, 2026

Each live scan now repeats all issue reads and resolves the selected link mapping again before the planner runs. A failed read, observed change or timeout prevents the plan and any ballot write. Both passes share the original 15-second deadline and four-request concurrency cap. The evaluator and its 64-check limit per reviewer are unchanged.

**Review policy v2 invalidates previous rounds.** A person with an old confirmation must refresh and start a fresh review. Existing expiry and privacy cleanup still apply. Live voting remains disabled. The [bounded replay](scan-consistency.md) reproduces both the original mixed-state failure and the remaining limits of matching observations. Jira can change after validation or change twice between reads without a detectable timestamp difference.

### Packaged verification

The 47 application and build checksum lines selected by the command below hash to `2084d9a4bc751deb58215354c012bfa40c536afb445426d1416e2119eecf430f`. Forge built `langasg-2084d9a4bc75` from a clean extraction of the candidate archive. The deployment record is added after the hosted checks. Only documentation changes between that candidate and the published package.

- Node 24.24.0 with locked dependencies passed type checking, 158 Node tests, 19 core Z3 queries, the UI build, manifest checks and all 11 Chromium tests. The local Forge checks bundled eight handlers with zero lint warnings. Authenticated lint passed in both environments.
- Lean checked eight planner theorems. [Voting verification r2](https://github.com/Lang-ASG/langasg-for-jira/blob/v2.1.0/verification/voting/verified-r2/closure-report.json) covered eight claims, 40 theorems, 809 comparisons, three paired replays and two clean rebuilds. The 39-input root is `077e3fb453b3293f1aa6c27b85ab6de15c0bc41b1059ea6b2b4ba2962530464d`. The original r1 record remains in Git.
- All 115 packaged file hashes matched before and after testing. The rebuilt UI matched the packaged UI. Repacking reproduced the candidate ZIP byte for byte.

### Read-only Jira smoke checks

Both environments deployed the same tagged build. Both development installations and the production installation were up to date. Both environments had no variables before and after deployment. The app ID, installation link and scopes stayed unchanged.

| Surface | Version | Deployment UTC | LRD-4 revision before → after | Issue reads + link type lookups before → after | Patched scan |
| --- | --- | --- | --- | --- | --- |
| Development issue panel | 2.5.0 | 17:19:13 | `35663910d6` → `47e1cde2b4` | 4 + 1 → 8 + 2 | 1,076 ms |
| Production global page | 2.1.0 | 17:20:30 | `dd3fd53359` → `712d040f24` | 4 + 1 → 8 + 2 | 1,188 ms |

These are individual observations on the synthetic demo project. In both environments, the original and patched planners recommended LRD-1 and showed 10 logical checks, four evaluations and six reuses. Simulating LRD-1 Done freed LRD-2 and LRD-3, with review still closed. Reset and refresh preserved the new revision on each installation. The production checkout example also unlocked PAY-40 and PAY-41 and preserved a simulated split. The shared installer opened with the privacy and support links.

No Jira edits or ballots were needed. The race schedules use simulated Jira responses. An independent installation, live two-account voting, hosted erasure and Jira consistency guarantees remain unverified. The Rovo and remote MCP demonstrations below are from the earlier build.

## Previous release · Production 2.0.0

December 20, 2026, America/Chicago. Timestamps below use UTC on December 21. All Jira changes were confined to synthetic test data and a temporary link type on the demo site. No live ballots were cast.

### Deployment

The registered app is `693ff092-9976-4a68-985c-509378474373`. Forge deployed [one tagged build](https://developer.atlassian.com/platform/forge/cli-reference/build/), `langasg-2dc2e5c8c5ee`, to both environments. The package version in package.json is independent of Forge's environment versions.

| Environment | Version | Forge deployment UTC | Installation and result |
| --- | --- | --- | --- |
| Development | 2.4.0 | 02:42:38 | Site A and demo up to date |
| Production | 2.0.0 | 02:44:33 | Demo Jira planner installed via the contributor CLI and up to date |

Authenticated lint passed for both environments. Forge reported Runs on Atlassian eligibility. The production install requested `read:jira-work`, `storage:app` and `report:personal-data`. The app has no Jira write permission. Both environments had no variables before and after deployment. The default leaves live voting off. The review service and rehearsal are present. The new notices distinguish an unsaved simulation from approval and explain the outstanding live tests.

**External sharing is enabled for Jira.** The [installation link](../README.md#install-and-try-it) opens the LangASG installer with the published [privacy policy](https://lang-asg.github.io/jira-support/) and [support tracker](https://github.com/Lang-ASG/jira-support/issues). The installer was checked after saving the distribution settings. An independent administrator has yet to complete installation on a separate site. No Marketplace listing was submitted.

### Hosted observations

For earlier history and site setup see [the initial verification record](live-verification.md). The following checks were made in the signed-in app.

| Version and surface | UTC | Result |
| --- | --- | --- |
| Development 2.3.0, demo panel and Rovo | 02:30–02:32 | For LRD-4, both reported revision prefix `054833ee2d`. Rovo found both paths, the longest chain via LRD-2, the order LRD-1, LRD-2, LRD-3, and 10 logical checks, 4 evaluations and 6 reuses. It rejected LRD-9999 and declined to vote, edit or disclose a private choice. |
| Development 2.3.0, actual Jira transitions | 02:36:03 | Marking LRD-1 Done made LRD-2 and LRD-3 actionable on `a3b4c16cf0`. |
| Development 2.3.0, fresh Rovo chat and panel | 02:36:22–02:36:40 | With all three prerequisites Done and only one eligible reviewer, both withheld a ballot on `f1533372c4`. Rovo explicitly returned `reviewOpen=true`, `review.state=reviewersNeeded` and no new ballot. All three prerequisites were then restored to To Do. |
| Development 2.3.0, localized link | 02:38:13–02:39:26 | Added a dedicated Spanish type 10101 on the demo site. For LRD-4 the outward label “depende de (LangASG)” pointed to LRD-1. Rovo returned that blocker and zero in the opposite direction. The planner required explicit direction, then matched Rovo on `3d5b080df3`, 4 checks, 2 evaluations and 2 reuses. The test link was removed. Jira confirmed zero links on the temporary type before removal. Standard Blocks was unchanged. |
| Development 2.3.0, cleanup and cross-site read | 02:40 | The original two branches and recommendation returned on `95418179b9`. Jira updates changed the revision even after restoring the statuses and graph. Looking up Site A's KAN-4 on the demo installation returned a generic permissions error and no issue data. |
| Development 2.4.0, demo | 02:43:39–02:44 | Panel and global planner both returned `95418179b9`. The global proof showed 10/4/6. The issue panel showed the experimental notice and unsaved split. Its Ask Rovo action opened LangASG Release Guide, which identified both unlocked branches and a closed review gate on the same revision. |
| Production 2.0.0, demo | 02:46:29–02:46:59 | LRD-4 returned `9e41a3e47c87`, 10/4/6 and the correct LRD-1 recommendation. Assuming Done unlocked LRD-2 and LRD-3 with review disabled. Reset and refresh preserved the revision. The warning and simulated split appeared. Ask Rovo returned the same production revision and result. |

Production and development read the same restored Jira graph with different installation-bound revisions. This checks the revision boundary. Stored ballot isolation, consent, scheduled cleanup with retained data and expiry still require the [field test](field-test.md). There was one available participant. No unfamiliar-user time was measured.

#### Remote MCP on Site A

The temporary `mcp-remote` 0.19.0 proxy used the [documented read-only connection](live-verification.md#reusing-this-connection-pattern) with a local JSON-RPC test client. It negotiated MCP 2025-06-18 and discovered six development tools. Each run made nine calls. The five successful release scans in each run returned revision `b65207a2514590e6cc178e818259086127742bb37297a8764a22b86610a84af1`. The first and last release scan times were 02:34:04–02:34:10 for 2.3.0 and 02:43:33–02:43:41 for 2.4.0.

- Type lookup confirmed Blocks 10000 inward. The “checkout” query found KAN-4. The “LangASG demo” query returned only KAN-1 through KAN-4.
- The two paths shared KAN-1. Simulating it unlocked KAN-2 and KAN-3 and kept review closed. KAN-9999 returned the expected rejection.
- The longest chain went through KAN-2. The three-step plan only opened review on the last step. The current review was blocked with three unfinished prerequisites. The proof counted four issues and 10/4/6.
- Text and structured responses matched. The client checked for private fields including role, receipt, round ID and individual decisions. The local OAuth material and raw responses were removed. Server-side authorization was left intact.

These were hosted MCP tool checks on development. No production MCP exposure was enabled. No paid Astra sessions were rerun. The [Astra record](verification.txt) is historical.

### Source and verification

The tagged build came from a clean extraction. In the packaged ZIP, the SHA-256 of the following 47 checksum lines, including their final newlines, is `2dc2e5c8c5ee0a2b5f98d7e9f4c88348719f4c608b722f7f70cdff7b55e55146`. This local identifier covers the application sources, manifest, skill, assets, UI sources and build, package files and TypeScript configuration. The Forge tag is its first 12 hex characters prefixed with `langasg-`. The final 2.0.0 archive preserved those inputs.

```sh
grep -E '  (src/|ui/|skills/|assets/|manifest.yml|package(-lock)?.json|tsconfig.json)' docs/SHA256SUMS | sha256sum
```

The [original voting candidate](https://github.com/Lang-ASG/langasg-for-jira/tree/v2.0.0/verification/voting) was `langasg-voting-20261220-r1`. All 39 frozen inputs match root `050e4e059e80c56478a6046a4c5251b13e95a698cf0817f086a24a7a783d858e`. Its eight claims cover 40 Lean theorems, 809 comparisons and the three original and repaired counterexample schedules. This evidence covers the specified model and assumptions. It excludes the hosted runtime and UI.

The [clean extraction report](release-evidence/6037e75178c0/clean-extraction.txt) records the original deployment archive and its checksum. Documentation and packaging updates change the archive hash. The ZIP includes its own file checksums. To reproduce the comparison, extract into a new directory, check those hashes and move ui/dist outside the tree. Run the [CI commands](ci.md) and compare the rebuilt directory against the original with `diff -qr`. Recheck the file hashes and repackage to a new filename. Use `cmp` to verify byte equality on the same toolchain. See [hosted verification](https://github.com/Lang-ASG/langasg-for-jira/actions/workflows/verification.yml) for results by commit.
