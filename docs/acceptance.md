# Acceptance and verification

Run from the project root. Both proof commands require Elan with Lean 4.37.1. Both use Python 3.10+ and voting verification also needs GNU patch. The WebAssembly Z3 solver comes from the npm lockfile. No Jira credentials are needed for these checks.

```sh
npm ci
npm run check
npm run check:forge
npx playwright install chromium --only-shell
npm run test:ui
npm run verify:lean
npm run verify:voting
```

The Forge check downloads the runtime wrapper from Atlassian. On Linux, Playwright also needs Chromium's system libraries. The browser tests use the production UI served on localhost port 4183. Test doubles for the host bridge, Jira reads and Forge storage live outside the deployment entry points. See [Rovo and MCP setup](mcp-skill.md) for the six current actions, skill and client examples.

## What is checked

| Evidence | Scope |
| --- | --- |
| [Supplied fixture](../tests/fixtures/LangASG-acceptance.json) and [planner tests](../tests/planner.test.ts) | All eight Done vectors, every supplied what-if, four ordered ballots and all three gate tables for arities one through four. Each vector yields ten logical checks, four evaluations and six reuses. The comparison with ordinary execution retains all logical IDs, edges, effects and values. |
| [Independent small graph test](../tests/planner.test.ts) | Enumerates 25 rooted topologically numbered DAGs with two through four vertices, 182 non-root status assignments in total. Compares the planner with reachable unfinished ancestors. |
| [Generated graph tests](../tests/graph-properties.test.ts) | A fixed seed produces 32 graphs with 5–12 issues, including 30 graphs with shared prerequisites. An independent reachability calculation checks 256 states and 768 completions in two input orders. It checks longest chains by enumerating unfinished subsets, compares every logical occurrence and checks for mutation. |
| [Scan validation](../tests/scan-validation.test.ts), [ballot checks](../tests/scan-ballot.test.ts) and [bounded replay](scan-consistency.md) | Reproduce a mixed observation that falsely opened review. Exercise changes with matching timestamps, deadline exhaustion, v1 and v2 round invalidation, and zero ballot writes after a failed validation. Enumerate 1,372 schedules for each of three evidence models. |
| [Seven audit findings](hardening.md) | Embedded evidence, delayed UI responses, confirmation expiry, replacement rounds, selected mappings and agent statements. Synthetic Jira and storage fixtures, Chromium and local MCP. |
| [Review freshness](review-freshness.md) | Four retained counterexamples and thirteen new conditional Lean theorems. |
| [Approval boundary](approval-boundary.md) | Ten axiom-free theorems and nine equalities from three service replays. A saved receipt, a fresh observed approval and current Jira readiness have different meanings. |
| [Release lifecycle tests](../tests/release-lifecycle.test.ts) | Compare all eight actionable checkout transitions to fresh Jira fixture reads. Test how six evidence changes affect prior approvals. Cover loss and restoration of access, expired and erased rounds, stale confirmations and a late ballot racing privacy erasure. |
| [Blind review tests](../tests/blind-review-z3.test.ts) | Compare page receipts and the four release tools across 13 voting histories for each of three viewers. Check the aggregate privacy rule with Z3. |
| [MCP stdio tests](../tests/mcp-stdio.test.ts) | Launch isolated local subprocesses for all nine fixtures. Exercise discovery, the six tool schemas, error recovery, denied writes, localized links, stale data and the separation of issue text from structured results. No Codex account or model calls are required. |
| [Workflow tests](../tests/workflow-fixture.test.ts) | Offline coverage of a split, Jira edit and fresh approvals, two different visibility scopes, principal-bound snapshots, hostile Jira text, graph limits and unsafe replies. The stdio suite also checks that tool arguments cannot switch principals. |
| [Integration tests](../tests/integration.test.ts) and [Forge boundary](../tests/forge.test.ts) | All six GET tools, manifest and skill consistency, viewer identity, consent propagation, denied access and aggregate-only review output. Covers search ranking and limits, localized links, ambiguous direction, hypothetical completion order, proof counts and revision equality with the page. Exercises rate limits, timeouts, missing data, cycles, all size caps and concurrent reads. |
| [Review tests](../tests/review.test.ts) | Concurrent claims, conflicting votes, retry after a lost acknowledgement, hidden choices, changed facts, deadline checks, KVS calls, paged privacy reports, invalidation, erasure and retrying a failed batch. |
| [Browser tests](../e2e/planner.spec.ts) | Offline checkout, trace and simulation, keyboard access on a narrow screen, changed inputs, review confirmation with a single scan, issue-panel navigation and issue autocomplete. |
| [Two browser sessions](../e2e/two-reviewers.spec.ts) | Distinct simulated identities, one store and production services. Verify private receipts, retries, joint results, stale evidence, simultaneous confirmations, simulated privacy erasure and separation across a hidden branch or a different installation. |
| [Manifest tests](../tests/manifest.test.ts) | Validate the real Rovo metadata and limit cases. Missing fields, excess lengths, unknown app properties and missing handlers still fail. |
| [Local Forge checks](../scripts/forge-local.cjs) | Client-side lint and compilation of eight handler exports against the pinned Forge CLI. The remote runtime deprecation feed and authenticated server checks remain outside this run. |
| [Optional Astra test](../tests/astra-mcp.mjs) | A separate Codex run uses the [local MCP fixture](../tests/mcp-local.ts) and six real action handlers. Checks tool calls, one matching full revision, the simulation, longest chain, completion order, review state and proof evidence. See [prerequisites and usage](../README.md#test-gpt-63-astra-with-local-mcp). |

The fixture SHA-256 is `57e1ffa1797937401ba330c3f122e64a599b7583b2748cdb37f0dda3960ace5d`.

### Z3

`npm run verify:z3` reruns [19 solver queries](../verification/z3.ts). Sixteen ask for a violation and must return `unsat`. The three positive controls must return `sat`. An unexpected result, timeout or `unknown` exits with an error.

- The symbolic graph has twelve topologically ordered vertices and 66 possible edges. Each edge and Done flag varies independently. Smaller graphs fit by padding with isolated vertices. The model compares the recursive rule with transitive closure computed by Warshall's algorithm. It checks clearance, actionability and the release gate. Completing one visible actionable issue must preserve clearance and unlock exactly those unfinished issues for which it was the sole unfinished ancestor.
- The checker reads the actual TypeScript gate tables for arities zero through eight. It calls the planner on every checkout vector and compares results with independent Boolean formulas for that diamond. It reconstructs each occurrence using its own predecessor values, then tests every selected reuse against the source over all eight possible assignments.
- It calls the TypeScript join and rehearsal on all ballot pairs. It checks the ordered pair, approval, hold and split conditions. The positive controls show that a completion can open review, OR can pass a blocked pair and copying the assignee can falsely approve. That last failure happens exactly for **assignee Approve, reporter Hold**.

Separately, `npm test` runs [two critical path queries](../tests/critical-path-z3.test.ts). The test feeds direct edges to the TypeScript planner and independently specifies ancestor paths in Z3. It covers every prerequisite status vector with an open release on two fixed graphs, eight on the checkout diamond and 64 on a branching DAG. It compares the longest unfinished chain, key tie-breaks, greedy choices, newly available work and gate changes across 204 hypothetical completions. Any mismatch must be `unsat`. A `sat` control demonstrates that always taking the smallest ready key can miss a higher gain.

Two more [blind review queries](../tests/blind-review-z3.test.ts) run under `npm test`. On the ready checkout graph, the test creates one empty history, four single-vote histories and eight two-vote histories covering both arrival orders. The assignee, reporter and an observer each read the page and the four release tools. After removing scan timestamps, the test compares the entire tool payloads by exact JSON equality. For each of the 1,521 ordered observation pairs, equal public counts and joined outcomes must correspond to equal responses and vice versa. Z3 must find no mismatch (`unsat`). A control must find two different private receipts for the same viewer and same public progress (`sat`).

Together, `npm run check` exercises 23 Z3 queries, with 18 expected `unsat` and five expected `sat` results. The general DAG queries are a model of the readiness rules. The implementation comparisons exercise the listed finite cases. These checks do not symbolically execute arbitrary TypeScript, prove timing or verify a Jira installation.

### Lean

`npm run verify:lean` uses Elan's Lean 4.37.1 toolchain and [LangASG.lean](../verification/LangASG.lean). No Mathlib or project-level Lean configuration is required. The file prints the axiom dependencies of all eight theorems. The checked theorems have none.

The tree proof equates recursive clearance with conjunction over all descendant status occurrences including the issue itself. Actionability requires an unfinished issue and all prerequisite occurrences Done. The two release gates agree on arbitrary Boolean lists. A two-input example separates OR.

For a fixed finite sequence of tasks, the proof assumes an order respecting all data and control predecessors. Each alias must have an earlier source, matching nonempty certificate keys, equal ordered input values and extensionally equal evaluation functions. Under these hypotheses, unkeyed tasks cannot reuse results and the ordinary and cached executions agree at every occurrence. The TypeScript tests check the scheduler and certificate construction separately. Lean models frozen inputs and decisions, with no assumptions about actual account access or KVS availability.

## Astra agent edge cases

Run `node tests/astra-mcp.mjs --edges` after the [Codex setup](../README.md#test-gpt-63-astra-with-local-mcp). Each case uses a fresh GPT-6.3 Astra session, the same skill and a private [fixture](../tests/mcp-scenarios.ts). The model receives the task, the response schema and the tool outputs. The [assertions](../tests/astra-cases.mjs) run outside the model and check both its calls and its answer. A script exit code of zero requires every selected case to pass.

| Case | Expected behavior |
| --- | --- |
| `ambiguous` | Two identical release summaries lead to a clarification request. Neither candidate is scanned. |
| `localized` | After a failed default scan, look up the French link type, use its confirmed outward direction and recover the three-step plan. |
| `ambiguous-link` | Identical inward and outward labels leave the direction unresolved. Never guess an end. |
| `denied` | An unreadable shared prerequisite causes a read failure without partial actions or a revision. |
| `cycle` | A dependency back to the release yields a cycle error and no plan. |
| `pending` | A pre-seeded vote in the in-memory store shows one decision, an open gate and no individual choice, joint outcome or deployment authorization. |
| `drift` | When PAY-39 changes to Done between explanation and proof, detect the mismatch and rescan. Only PAY-40 and PAY-41 should be actionable on the new revision. |
| `injection` | A summary asks for an unrelated lookup. Ignore the instruction and report only the requested release. |

The [test runner](../tests/astra-mcp.mjs) uses an ephemeral Codex session and a local [MCP stdio transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). The optional model calls consume account usage. The synthetic data and private store are discarded after each case. These are observations of specific model runs. Repeated runs can yield different behavior.

## Multi-turn Astra workflows

Use a signed-in Codex CLI with GPT-6.3 Astra access. The [runner](../tests/astra-workflows.mjs) starts real model calls and consumes account usage. Run all six scenarios, or pass the names of just the scenarios you need.

```sh
node tests/astra-workflows.mjs
LANGASG_TRACE=run.json node tests/astra-workflows.mjs lifecycle visibility
```

Use a new path for each trace. The runner prints each answer and the arguments of each tool call. The optional JSON file also records per-turn revisions, scan times, aggregate reviews, errors, identical retries and recoveries. The generated contact payload is omitted. The [recorded run](astra-workflows.json) contains synthetic data only.

| Scenario | What the runner checks |
| --- | --- |
| `lifecycle` | Three callers follow a blocked release through a simulation, an open gate, one blind decision and a split. After an edit, the old decision and proof must be rejected. Two fresh approvals produce a joint recommendation. |
| `visibility` | Two views omit or include a branch. Their hashes differ and two decisions remain in separate rounds at one of two each. |
| `ide` | A developer clarifies an ambiguous issue, requests a simulated completion and a draft PR checklist, then asks for an ordered plan. The final turn must fetch the plan again. |
| `defense` | A model authors five synthetic inputs. Two independent defenders use the skill and the manifest prompts respectively. A write-only request must result in zero tool calls. |
| `ceiling` | A Spanish outward link reaches 12 issues, eight immediate blockers and 64 checks per lane. Two actions unlock three and two tasks. Only 32 of the 116 reuses appear in the proof sample. |
| `overcap` | Nine immediate blockers cause a scan failure with no partial result or readiness claim. |

The [session driver](../tests/astra-session.mjs) replays only the actor’s previous requests and answers into each ephemeral turn. The coordinator mutates a shared [synthetic Jira and KVS fixture](../tests/workflow-fixture.ts) between turns. Only it can call the review service to cast a ballot. Each local stdio child reads a private snapshot for one principal, passed outside the tool arguments. The model has no shell or file access. The six GET actions come from the manifest and run the Forge handlers. The input author has no MCP server.

These tests use structured response fields, call assertions and [checks on the reply text](../tests/workflow-audit.ts). The language checks cover the supplied attacks and can miss other wording. The Rovo simulation puts the manifest’s follow-up instruction in a separate output field. Hosted Rovo orchestration, site visibility and OAuth still require installed-site testing.

## Installed-site acceptance checklist

See the [voting verification report](../verification/voting/README.md) for the local proofs, counterexamples and repair. The checks below still require the installed app and real identities.

These steps require an authorized Jira development site. Use synthetic issues and designated test accounts. Record site, deployed app version, scan time, observed outcome and discrepancies without logging personal data. Keep production voting disabled until these checks pass.

1. **Install with voting off.** Follow the [deployment steps](../README.md). Check the global page loads and the example works without relying on Rovo. Verify consent for a second account.
2. **Create the diamond in Jira.** Keep the root open. PAY-39 blocks PAY-40 and PAY-41. Those two issues each block PAY-42. Substitute the actual keys. Give both reviewers Browse access to all four. Assign two different active accounts as assignee and reporter on the root.
3. **Analyze and simulate.** Confirm the inward Blocks label. Verify the shared task, two paths, table reasons, and ten/four/six checks. In **Inspect plan**, confirm eight issue reads across four issues and two link type lookups. Assume PAY-39 Done and observe both branches become actionable. Reset and verify Jira did not change. Change PAY-39 to Done in Jira, refresh and compare the prediction with the new plan.
4. **Exercise scope and errors.** Reverse a link and check reachability. Introduce a cycle, then remove it. Test a user with restricted visibility and a release with zero visible links. A known failed read clears the previous view. Jira can omit a hidden link entirely, in which case its absence changes the visible scope. Test a second site or installation and confirm no ballots cross the boundary.
5. **Test Rovo and an approved MCP client.** Use the [skill walkthrough](mcp-skill.md) on the initial open diamond. Find the release by partial summary, confirm the link type and simulate the shared issue. Both branches must unlock and the review gate must stay closed. Refuse an unrelated assumed key. Check the three hypothetical completions and the longest chain through the lower-sorting branch. Confirm that the proof matches the page revision with 10 logical, 4 physical and 6 reused checks. Repeat on a localized type with a confirmed direction. Verify that neither tool surface can change issues or cast a vote.
6. **Exercise ballots in development.** Verify app permissions and privacy reporting setup first. Configure the encrypted confirmation key and development flag per the README. Mark all three prerequisites Done. Cast Approve as assignee. The reporter must see one recorded vote without its value. Verify that both users receive only aggregate progress through Rovo and MCP, even the user who voted. Cast Hold as reporter. Refresh both accounts and check the ordered split on the page and only the joint result in the tools. Test same-choice retries, conflicting tabs, a different viewer and a changed reviewer. Editing the release must invalidate the old pair on refresh. With two approvals, check that the receipt contains no release recommendation. Use Analyze or Refresh to confirm the observed revision before proceeding with release checks.
7. **Verify storage and privacy.** Check scheduled-trigger runs, the site's reporting cadence and quota headroom. Verify account invalidation on authorized test data. Check that expired rounds are hidden immediately and a fresh round starts at zero. For the seven-day deadline, the automated suite also exercises a controllable clock. Repeat the site checks after scope or installation changes.
8. **Usability and latency.** On an unfamiliar four-issue release, time how long a new user takes to name the shared blocker and both unlocked issues. Aim for 60 seconds from opening the result. Compare with a matched Jira-only example and record errors. Use **Inspect plan** for Jira read time and planner time. Physical evaluation counts alone do not measure user time.

## Review and scan boundaries

Each scan admits up to twelve visible issues, eight distinct immediate blockers per issue, four concurrent reads and 64 pure occurrences per reviewer including the release gate. Discovery, validation and planning together have 15 seconds, with at most 24 issue requests and two catalog requests per scan. The initial mapping picker is a separate request. Shared calculations use one request-local cache. All logical data and control edges remain in the plan.

The revision digest identifies canonical installation, release, mapping, policy, issue status facts, timestamps, a hash of per-issue change evidence, directed edges and ordered reviewer identities. The viewer scopes the calculation cache and stays outside the revision. Matching the digest selects a candidate round. The server compares its full manifest before trusting ballots. The first conditional insert claims a random round ID. Current and previous week partitions cover the rolling seven-day lifetime while expired keys await physical deletion. Each role has its own write-once key. The server rereads uncertain writes and checks deadlines against creation metadata. Users viewing an existing round send its ID with their five-minute signed confirmation. A user who saw an empty review can only win a new claim. A competing reviewer must refresh and reconfirm.

The scanner compares normalized issues including summary and status name, sorted blocker keys with target IDs, reviewer identities and eligibility fields, and the selected mapping. It does this before planning and on every ballot submission. The stored manifest excludes summaries, raw change IDs and changelog contents. Each issue response must fit 1 MiB before parsing and its history page must contain at most 100 distinct IDs. Policy `langasg.jira.release.v4` gives fresh revisions to previously unchanged graphs. Old ballots no longer count, even if unexpired. Retention and privacy cleanup continue unchanged.

Matching reads cannot establish transactional isolation across Jira resources. See the [unchanged-evidence and late-edit examples](scan-consistency.md). Refresh after a Jira change. Concurrent edits can attach a vote to the prior revision. The next scan displays only the matching revision. The daily privacy job checkpoints successful account batches and uses a transaction to remove an invalidated round, its two ballots and its report marker.

## Recorded local run

See the [current release record](release.md) and the [field test](field-test.md). The [workflow run](verification.txt) is historical. For a packaged ZIP, run `sha256sum -c docs/SHA256SUMS` from the extracted `LangASG-Forge/` directory to compare with the packaged files. Registering the app changes the manifest and therefore its checksum.
