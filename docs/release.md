# LangASG for Jira release record

December 20, 2026, America/Chicago. Timestamps below use UTC on December 21. All Jira changes were confined to synthetic test data and a temporary link type on the demo site. No live ballots were cast.

## Deployment

The registered app is `693ff092-9976-4a68-985c-509378474373`. Forge deployed [one tagged build](https://developer.atlassian.com/platform/forge/cli-reference/build/), `langasg-2dc2e5c8c5ee`, to both environments. The package version in package.json is independent of Forge's environment versions.

| Environment | Version | Forge deployment UTC | Installation and result |
| --- | --- | --- | --- |
| Development | 2.4.0 | 02:42:38 | Site A and demo up to date |
| Production | 2.0.0 | 02:44:33 | Demo Jira planner installed via the contributor CLI and up to date |

Authenticated lint passed for both environments. Forge reported Runs on Atlassian eligibility. The production install requested `read:jira-work`, `storage:app` and `report:personal-data`. The app has no Jira write permission. Both environments had no variables before and after deployment. The default leaves live voting off. The review service and rehearsal are present. The new notices distinguish an unsaved simulation from approval and explain the outstanding live tests.

**External sharing is enabled for Jira.** The [installation link](../README.md#install-and-try-it) opens the LangASG installer with the published [privacy policy](https://lang-asg.github.io/jira-support/) and [support tracker](https://github.com/Lang-ASG/jira-support/issues). The installer was checked after saving the distribution settings. An independent administrator has yet to complete installation on a separate site. No Marketplace listing was submitted.

## Hosted observations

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

### Remote MCP on Site A

The temporary `mcp-remote` 0.19.0 proxy used the [documented read-only connection](live-verification.md#reusing-this-connection-pattern) with a local JSON-RPC test client. It negotiated MCP 2025-06-18 and discovered six development tools. Each run made nine calls. The five successful release scans in each run returned revision `b65207a2514590e6cc178e818259086127742bb37297a8764a22b86610a84af1`. The first and last release scan times were 02:34:04–02:34:10 for 2.3.0 and 02:43:33–02:43:41 for 2.4.0.

- Type lookup confirmed Blocks 10000 inward. The “checkout” query found KAN-4. The “LangASG demo” query returned only KAN-1 through KAN-4.
- The two paths shared KAN-1. Simulating it unlocked KAN-2 and KAN-3 and kept review closed. KAN-9999 returned the expected rejection.
- The longest chain went through KAN-2. The three-step plan only opened review on the last step. The current review was blocked with three unfinished prerequisites. The proof counted four issues and 10/4/6.
- Text and structured responses matched. The client checked for private fields including role, receipt, round ID and individual decisions. The local OAuth material and raw responses were removed. Server-side authorization was left intact.

These were hosted MCP tool checks on development. No production MCP exposure was enabled. No paid Astra sessions were rerun. The [Astra record](verification.txt) is historical.

## Source and verification

The tagged build came from a clean extraction. In the packaged ZIP, the SHA-256 of the following 47 checksum lines, including their final newlines, is `2dc2e5c8c5ee0a2b5f98d7e9f4c88348719f4c608b722f7f70cdff7b55e55146`. This local identifier covers the application sources, manifest, skill, assets, UI sources and build, package files and TypeScript configuration. The Forge tag is its first 12 hex characters prefixed with `langasg-`. Subsequent test, documentation, CI and packaging changes leave these inputs unchanged.

```sh
grep -E '  (src/|ui/|skills/|assets/|manifest.yml|package(-lock)?.json|tsconfig.json)' docs/SHA256SUMS | sha256sum
```

The [voting candidate](../verification/voting/README.md) remains `langasg-voting-20261220-r1`. All 39 frozen inputs match root `050e4e059e80c56478a6046a4c5251b13e95a698cf0817f086a24a7a783d858e`. Its eight claims cover 40 Lean theorems, 809 comparisons and the three original and repaired counterexample schedules. This evidence covers the specified model and assumptions. It excludes the hosted runtime and UI.

The [clean extraction report](release-evidence/6037e75178c0/clean-extraction.txt) records the original deployment archive and its checksum. Documentation and packaging updates change the archive hash. The ZIP includes its own file checksums. To reproduce the comparison, extract into a new directory, check those hashes and move ui/dist outside the tree. Run the [CI commands](ci.md) and compare the rebuilt directory against the original with `diff -qr`. Recheck the file hashes and repackage to a new filename. Use `cmp` to verify byte equality on the same toolchain. See [hosted verification](https://github.com/Lang-ASG/langasg-for-jira/actions/workflows/verification.yml) for results by commit.
