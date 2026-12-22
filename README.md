# LangASG for Jira

**[Install on Jira Cloud][install]** · [Privacy policy](https://lang-asg.github.io/jira-support/) · [Get support on GitHub](https://github.com/Lang-ASG/jira-support/issues)

[![LangASG verification](https://github.com/Lang-ASG/langasg-for-jira/actions/workflows/verification.yml/badge.svg?branch=main)](https://github.com/Lang-ASG/langasg-for-jira/actions/workflows/verification.yml)

LangASG shows which Jira issue to finish first, what it would unblock, and whether the release can enter review. It follows the dependencies you can see. Simulations leave Jira unchanged.

**[v2.2.1 audit and fixes](docs/hardening.md)** · [What approval establishes](docs/approval-boundary.md) · [Review freshness proofs](docs/review-freshness.md)

## Install and try it

1. Ask a Jira Cloud site administrator to [install LangASG][install]. Choose the Jira site and review the requested permissions.
2. In Jira, open **Apps → LangASG** and select **Try the checkout example**. The example works without any project setup.
3. Choose **Assume Done** on PAY-39. PAY-40 and PAY-41 become actionable together. Select **Reset** to return to the original plan.
4. To use your own work, enter a release issue key and confirm which link points to its prerequisite. For standard Blocks, choose **is blocked by**.

For help, [open a support request](https://github.com/Lang-ASG/jira-support/issues/new/choose). Issues are public. Use synthetic examples and omit private Jira content, site addresses, account details and credentials.

**Live voting is experimental and disabled by default.** Try both reviewer roles in **Rehearse review** without saving decisions. The voting and cleanup tests use simulated accounts. Two-person voting and erasure still need live testing. Follow your usual release approval process. See the [deployment record](docs/release.md) and [installed-site checks](docs/acceptance.md#installed-site-acceptance-checklist).

![Finishing PAY-39 unlocks the API and web tasks in the checkout example](docs/checkout.png)

## Run locally

Use Node 24.22.1 or later in the 24.x line and npm. CI uses Node 24.24.0. The lockfile includes Forge CLI 16.2.0, TypeScript and Z3.

```sh
git clone https://github.com/Lang-ASG/langasg-for-jira.git
cd langasg-for-jira
npm ci
npm run dev
```

If you have a packaged `LangASG-Forge.zip`, extract it and run the npm commands from `LangASG-Forge/`. Only the packaged ZIP includes the prebuilt UI and generated `docs/SHA256SUMS`. On Linux, verify it with `sha256sum -c docs/SHA256SUMS` before changing the manifest.

Open the Vite URL and choose **Try the checkout example**. Use **Why this task?** to trace both paths from PAY-39. Choose **Assume Done** to unlock PAY-40 and PAY-41, then **Reset**. **Inspect plan** shows why ten logical checks need four evaluations. **Rehearse review** shows how copying one decision could turn a split into a false approval. The example works without Jira credentials and cannot save votes.

## Verify a clean build

After `npm ci`, run these commands from the same directory. The [CI workflow](.github/workflows/verification.yml) runs the same regression suite without using a Jira or model account. See [CI setup](docs/ci.md). The Lean check requires [Elan](https://lean-lang.org/install/) with Lean 4.37.1. The browser suite uses Chromium’s headless shell and localhost port 4183. On Linux, install [Chromium’s system dependencies](https://playwright.dev/docs/browsers#install-system-dependencies) if needed.

```sh
npm run check
npm run check:forge
npm run verify:lean
npm run verify:voting
npx playwright install chromium --only-shell
npm run test:ui
```

- `check` runs TypeScript, unit and integration tests, Z3, the production UI build and manifest validation. The [local validator](scripts/validate.cjs) adds Rovo discovery fields to a private copy of the pinned Forge schema, leaving the manifest and installed package intact. The [planner tests](tests/planner.test.ts) use the [acceptance fixture](tests/fixtures/LangASG-acceptance.json).
- `check:forge` downloads the Forge runtime wrapper, runs client-side lint and bundles all eight handler exports. Authenticated lint and hosted validation still require registration.
- [Lean](verification/LangASG.lean) checks eight theorems about the planner model. [Z3](verification/z3.ts) checks bounded properties and counterexamples. [Playwright](e2e/planner.spec.ts) exercises the built UI with a simulated Forge host. [Two-session tests](e2e/two-reviewers.spec.ts) use separate Chromium contexts with the real review and cleanup logic, synthetic identities, simulated Jira data and an in-memory store.
- [Voting verification](verification/voting/README.md) checks 67 additional Lean theorems, including ten on [approval and current readiness](docs/approval-boundary.md), and compares the voting service with the model on a frozen set of inputs. The standalone command requires Lean 4.37.1 via Elan, Python 3 and GNU patch in addition to the npm dependencies.

These checks need no Jira credentials. They cannot establish live permissions, storage behavior, throughput or Rovo and MCP availability. See [acceptance and verification](docs/acceptance.md) for proof assumptions, test coverage and the installed-site checklist.

For a faster offline run after installation, use `npm test`. It includes [release changes and review cleanup](tests/release-lifecycle.test.ts), [generated dependency graphs](tests/graph-properties.test.ts), [blind review visibility checks in Z3](tests/blind-review-z3.test.ts) and [MCP protocol tests](tests/mcp-stdio.test.ts) covering all nine synthetic scenarios. The offline suite makes no model calls. Run `npm run verify:z3` separately for the 19 core planner queries.

## Deploy to a development site

Use an Atlassian developer account and a Jira Cloud site where you can install apps. Run the verification commands above on the original files. Replace `YOUR-SITE` below. [The manifest](manifest.yml) contains the registered LangASG app ID. Contributors should keep it. For an independent app, [register](https://developer.atlassian.com/platform/forge/cli-reference/register/) a separate copy once with `npx forge register "LangASG"` after login. A new app ID changes the frozen input hash. Retain the original verification and identify the new candidate separately.

```sh
npx forge login
npx forge lint -e development
npx forge deploy -e development
npx forge install -e development --product jira --site YOUR-SITE.atlassian.net
```

Follow the developer space and consent prompts. Rebuild before redeploying changes. Use [`forge install --upgrade`](https://developer.atlassian.com/platform/forge/cli-reference/install/) when an existing installation needs an upgrade. Keep production voting off until the [site checks](docs/acceptance.md#installed-site-acceptance-checklist) pass. Production has separate variables and uses `-e production` for lint, deploy and install.

## Plan a release in Jira

Enable Jira issue linking and grant consent when prompted. Both views work without Rovo or live voting.

- **Apps → LangASG** opens the global page. Enter a release key and choose **Analyze**, or search by summary and select a matching issue. Confirm the link label that points from the dependent to its blocker. For standard Blocks, use the inward **is blocked by** label.
- **LangASG Release Planner** on a Jira issue opens the panel for that issue. It scans automatically when a unique standard Blocks mapping exists. Otherwise, confirm the direction. Use **Change** to pick another mapping or **Open full planner** to launch the global page.

An issue clears when it and every prerequisite beneath it are Done. Unfinished issues with clear prerequisites are actionable. Select an actionable node or use the issue selector to explore alternatives. The planner ranks tasks by how many distinct issues each would unlock, breaking ties by key. **Table** gives the reasons for each state. **Refresh** discards simulations, rereads Jira and reports changes.

The [scanner](src/scan.ts) allows **12 issues including the release**, eight immediate blockers per issue, four concurrent Jira reads and 15 seconds per scan. The [planner](src/planner/engine.ts) allows 64 logical checks per reviewer before reuse. Cycles, incomplete reads, ambiguous mappings and exceeded limits block voting. Jira may silently omit inaccessible links. A release with no visible blockers requires a mapping and access check before it can accept votes.

Before planning or accepting a ballot, LangASG reads the visible graph, rechecks the selected link mapping, then rereads every issue. It compares issue identities, summaries, statuses, timestamps, blocker targets, reviewer details and bounded changelog evidence. A difference, missing evidence, failed read or timeout stops the operation. A full scan uses at most 24 issue requests and two link catalog requests. Both passes and planning share the 15 seconds. **Inspect plan** separates Jira reads from planner work.

Each [Jira issue request](src/jira.ts) includes `expand=changelog`. LangASG accepts at most 1 MiB per issue response before parsing, compares up to 100 history IDs and the total, and never paginates. A single hash binds that evidence to the issue IDs in the review revision. The app discards history bodies and stores neither the raw change IDs nor their authors.

A change can reverse without leaving different evidence, or arrive just after a read. The [bounded replay](docs/scan-consistency.md) retains both failures. The [Lean proof](docs/approval-boundary.md) shows why approval of the observed revision alone cannot establish current readiness.

## Rovo and Atlassian MCP

Select **LangASG Release Guide** in Rovo or choose **Ask Rovo** when available in a live result. Try “What does finishing PAY-39 unlock for PAY-42?” with real issue keys. The guide uses the [release-readiness-triage skill](skills/release-readiness-triage/SKILL.md). The same six [GET actions](src/agent.ts) are available through `langasg-mcp`.

| Tool | What it returns |
| --- | --- |
| `find-releases` | Up to eight visible issue matches for a release name, partial summary or key prefix |
| `list-link-types` | Link type IDs, both direction labels and the standard Blocks mapping when available |
| `explain-release` | Paths and ranked tasks, with an optional one-issue `assumeDone` simulation |
| `plan-critical-path` | Longest unfinished chain and a hypothetical completion sequence that reranks work after each step |
| `check-review-status` | Remaining blockers, review state and any available aggregate count or joint outcome |
| `inspect-plan-proof` | Revision, scan time, mapping, check counts, examples of reuse and verification notes |

The four release scans take `releaseKey`. For custom or localized links, pass both `linkTypeId` and `blockedByEnd` (`inwardIssue` or `outwardIssue`). Preserve the selected mapping and pass its full revision as `expectedRevision`. Compare `reviewEvidence` between aggregate reads using `expectedReviewEvidence`. Withhold conflicting outcomes even on identical revisions and ask for a new check. The tools cannot write to Jira or Forge storage and never return individual ballots or reviewer identities as review data.

[Rovo skills](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/) and [Rovo MCP](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/) are in Preview. Follow the [MCP client and skill guide](docs/mcp-skill.md) for admin enablement, OAuth and client configuration. Only connect clients approved to receive Jira issue text.

### Test GPT-6.3 Astra with local MCP

After `npm ci`, use a signed-in Codex CLI with access to `gpt-6.3-astra`. This optional test starts a real model session and consumes account usage. It sends the skill and synthetic checkout data to the model. The standard regression suite runs independently of this test.

```sh
node tests/astra-mcp.mjs
```

The [test client](tests/astra-mcp.mjs) starts a temporary, read-only Codex session. A [local stdio server](tests/mcp-local.ts) reads the six tools and their input schemas from the manifest and invokes the Forge handlers with simulated Jira responses and a test principal. It opens no listening port and makes no Jira calls. The client checks the MCP events and the model’s structured answer against the acceptance fixture.

For the open checkout release, the agent should find PAY-42, identify PAY-39 as the next task and show that finishing it unlocks PAY-40 and PAY-41. Review stays blocked. The proof should report 10 logical checks, 4 evaluations and 6 reuses. See the [recorded output](docs/verification.txt). Hosted Rovo, Atlassian OAuth and Jira access require the [installed-site checks](docs/acceptance.md#installed-site-acceptance-checklist).

Run `node tests/astra-mcp.mjs --edges` for eight additional model sessions. Each starts with fresh synthetic data. The [edge cases](docs/acceptance.md#astra-agent-edge-cases) check ambiguous releases, localized and ambiguous links, access failures, cycles, a pending blind vote, changing evidence and misleading instructions in Jira text. To run only selected cases, pass their names, for example `node tests/astra-mcp.mjs pending drift`.

For multi-turn sessions, run `node tests/astra-workflows.mjs` with a signed-in Codex CLI. Each turn counts toward your account usage. The [workflow guide](docs/acceptance.md#multi-turn-astra-workflows) covers individual scenarios, isolation and saving an audit trace. The offline suite exercises the same synthetic state transitions without a model.

## Voting and privacy

This repository includes the [verified voting repair](verification/voting/README.md), the Lean inputs, evidence and all three red-team replays. The [field test](docs/field-test.md) describes the remaining human and hosted checks.

**Live voting defaults to off.** An open release needs at least one visible blocker, all prerequisites clear and two distinct active Atlassian users in **Assignee** and **Reporter**. The [review service](src/review/service.ts) checks the caller’s role and the [revision evidence](src/review/evidence.ts). Each role’s first confirmed choice is final for that round. Until both vote, the Jira UI shows the count and at most the caller’s own receipt. Two approvals apply only to that observed revision. Resolve a hold in Jira, update the release and refresh for a new revision.

**Review policy v4 invalidates every earlier review round.** Refresh and collect fresh decisions if voting is enabled. Old ballots remain subject to the existing expiry and privacy cleanup rules.

A confirmation expires five minutes after analysis starts. The server binds it to the signed-in reviewer, installation, full revision and round. If both users start with no round, the first successful claim opens it. The other user must refresh and confirm the new round. A confirmation cannot move to an existing replacement.

Confirming a vote uses one validated scan. The response is a receipt. Use **Refresh** or **Analyze** to check the graph again before acting. A fresh result can report two approvals for a matching revision. It still leaves current readiness unverified. Jira can change after any read. The app never authorizes a deployment.

The manifest requests three scopes and declares no external permissions or Jira write scopes.

- `read:jira-work` reads issues, suggestions and link types [as the signed-in user](https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestjira/).
- `storage:app` stores revision evidence, reviewer account IDs, role ballots, timestamps and reporting progress in installation-scoped Forge KVS. It excludes issue keys, summaries, display names and email addresses. Rounds expire seven days after the first claim. Expired records are ignored immediately. [Physical deletion](https://developer.atlassian.com/platform/forge/storage-reference/kvs-api/) may take up to 48 additional hours.
- `report:personal-data` supports a [daily privacy job](src/review/privacy.ts) that reports due accounts through the [Privacy API](https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/) and erases affected rounds when accounts close or change. The SDK omits the cycle header. Confirm the [reporting interval](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/) and set `LANGASG_PRIVACY_CYCLE_DAYS` if it differs from seven days. Monitor trigger failures.

After read-only checks and privacy setup, use dedicated test accounts and synthetic issues to exercise real ballots in development. Voting stays disabled without both the explicit flag and an encrypted `LANGASG_CONFIRMATION_SECRET` (at least 32 characters). Generate a separate random key for each environment. Rotating the key invalidates outstanding confirmations. Keep it out of source code and client payloads. The first command below generates a new key and reads it through standard input.

```sh
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" | npx forge variables set -e development --encrypt --read-secret-value LANGASG_CONFIRMATION_SECRET
npx forge variables set -e development LANGASG_LIVE_VOTING true
npx forge deploy -e development
```

Set the same flag to `false` and [redeploy](https://developer.atlassian.com/platform/forge/cli-reference/variables-set/) to stop collection. Cleanup continues while voting is off.

## Rebuild the release archive

Run `npm run build` and then `python3 scripts/package-release.py` at the project root. The script checks the voting input and evidence hashes and packages an explicit set of files, including the workflow and prebuilt UI. It writes a fresh `docs/SHA256SUMS` inside the ZIP. Extract into a new directory and check those hashes before running the verification commands. See [release evidence](docs/release.md) for how to compare the packaged UI with a clean build.

[install]: https://developer.atlassian.com/console/install/693ff092-9976-4a68-985c-509378474373?signature=AYABePqJ6cquIJFLrdvl3vCQjDcAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBQfXg1d%2FeK1ZR2hNBHn2qIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDF1IZhIqLPO1UW6C5QIBEIA77rN7tUJrJ9vOQ7K%2Fq97qeUCerMoaSTtDa7bStINErQDmrzt3E%2FVxcjvmV%2FhFbxyaEz%2FrHI9wFXnMjCgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgENcxGqnt%2FeYJ2XgxYe3NHuAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMBgblo5hZvVkNLZ1eAgEQgDtqYAppa2LlQoRGh1Qs2vQ9BbHcpW2hlchHOtef4lOUpIsQacv4yrOxL29Xe8JigyrgR%2BEb4cUWxutmdwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWi7n6KbaZZN9l8gzSw9U4YAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAz9gx65aSgNnj%2FAXDACARCAOwkMhgJ%2BNxBOeuhruQgoepjy97sx1y1h%2Ff2BdFBLIaIGVF%2FAVJk5dKc51CcLJ7VfJDTmOZld8waC8JEPAgAAAAAMAAAQAAAAAAAAAAAAAAAAALQZeoaJfPeAvbRZQMiYper%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIKid4E4HkZPN%2FaxcANkQjDZLUdVXYc3FY7%2F7pBh98T4WWm29Fn7lU8ciqxsjda6fVKsw908zVjgAfdB3PP1JW5mzo%3D&product=jira
