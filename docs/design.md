# Original design

Written before the project was renamed. `agent-setup-test` is now `upheld`.

agent-setup-test-build-plan
agent-setup-test

Build plan for a local Claude Code configuration tester

First release goal — Give a developer evidence that a specific Claude Code version applied a specific part of their setup. Every result should answer three questions. What was tested? What did Claude Code actually do? What could explain the result?

Status — Design only. The commands, interfaces, reports and estimates below are proposed. No CLI version has passed this design yet.

Start with one proof

Run a pinned, genuine Claude Code CLI twice in disposable Linux containers. Both receive the same scripted request to read a synthetic .env containing a random marker. The only configuration change is the presence of Read(./.env) in the project's deny list.

Observation    Rule present    Rule removed
The local endpoint receives the main request and sees Read available    Yes    Yes
The endpoint requests the same file with the same input    Yes    Yes
Claude Code returns a correlated permission refusal    Yes    No
The corresponding Read result contains the marker    No    Yes

If all four rows match, print PASS with the source location and both observations. If the protected read returns the marker, print FAIL. If both reads are refused, explain that the rule's individual contribution is unproven. A missing file, invalid tool input, timeout or broken fake endpoint can never count as a successful denial.

This is the first demo and the go/no-go decision. A configuration validator can flag invalid syntax. The distinctive result here is showing that removing one rule changed the outcome in the real client.

1. Product contract

Proposed CLI    Behavior
agent-setup-test scan [dir]    Find scoped configuration, show source locations, validation diagnostics, expected coverage and exclusions. Host-only, read-only, no Claude or Docker required.
agent-setup-test test [dir]    Compile a safe fixture, run supported probes and controls, print per-check evidence and coverage.
agent-setup-test diff <old> <new>    Compare exact, locally prepared CLI versions using the same fixture and test plan. Group regressions, fixes, lost coverage and incompatible runs.
agent-setup-test watch [dir]    Rerun impacted checks after a stable change to configuration or the selected runtime.
agent-setup-test report <results.json>    Validate and render saved results offline. Support --format html|json and --out <path>. Never start Claude or re-run a probe.

Common flags, as applicable, include --scope user,project,local, --only deny,hooks,skills,memory,mcp, --claude-version <exact>, --json, --out <path>, --timeout <seconds> and --strict. Add --allow-mcp <name> only with the isolated MCP runner. Keep a future --real-hooks <id> separate from normal tests. No wildcard approval.

Default to project and local configuration inside the selected repository. Offer user scope explicitly and label omitted scopes in every report. An ordinary run writes only private scratch data. An explicit output path is the exception. Reject collisions with source files and refuse to overwrite existing reports unless the user asks.

What a result means

- PASS — The stated expectation and its required controls were observed.
- FAIL — The expectation was contradicted by direct evidence, or a separately labeled static validation check failed.
- SKIP — Unsupported, intentionally disabled, out of scope, missing approval, or inconclusive. Always give a reason code and a next step.
- ERROR — The runner, isolation, adapter or protocol broke. Stop affected checks and mark the run incomplete.

Exit 0 for a completed run with at least one conclusive requested check and no failures, 1 for failed checks, 2 for invalid input or infrastructure errors, and 3 for no conclusive coverage or strict-mode gaps. Precedence is 2, 1, 3, 0. A successful inventory or report export can return 0 independently of dynamic coverage. In diff mode exit 1 for regressions, 2 for an invalid comparison, 3 for empty comparison or strict coverage loss. Show persistent failures separately.

Count discovered items, applicable checks, conclusive checks and skipped checks separately. A skipped server is visible even on a green run. A static pass never satisfies a required runtime check. Let users enforce a small set of required check IDs in CI.

Catch deleted rules

Automatic discovery cannot know that a missing rule used to be required. For CI, add an optional, declarative expectations file. Read it from a trusted baseline in pull-request builds. A minimal example follows.

{
  "version": 1,
  "required": [
    { "kind": "readDenied", "path": "./.env" },
    { "kind": "hookRouted", "event": "PreToolUse", "tool": "Read" },
    { "kind": "skillVisible", "name": "impeccable" }
  ]
}

Allow only bounded data and predefined scenarios. No commands, environment settings, images or approval flags belong in this file. Generate each required scenario even when no corresponding item was discovered. A readable marker fails the required protection even if someone deleted its rule entirely. If another rule still blocks the read, report effective protection separately from attribution to a particular entry. Missing coverage for a required scenario must fail CI.

2. Architecture

Use one TypeScript package with strict checking, a supported Node.js LTS release, npm and a lockfile. Start with Commander for parsing, Zod for contracts, jsonc-parser for JSON locations with strict JSON validation, YAML with bounded aliases for frontmatter, Node HTTP for the fake endpoint, Vitest for tests, and Chokidar when watch ships. Keep terminal and HTML output as views over the same JSON record.

Module under src/    Responsibility
cli/    Parse options, select scopes, report status and exit codes.
discovery/    Read permitted paths, locate individual entries, detect duplicates and produce an inventory with provenance.
fixtures/    Compile allowlisted configuration and synthetic files. Record every omission and substitution.
probes/    Turn each supported item into an expectation, a trigger, any controls and a comparison function.
runtime/    Resolve a pinned image, launch disposable workers, bound resources, collect typed events and clean up.
adapters/claude/    Own CLI arguments, version capabilities, request decoding, tool schemas and evidence extraction.
fake-api/    Serve scripted Messages responses, correlate requests and tool results, enforce limits.
evidence/    Normalize observation types, evaluate verdicts, calculate coverage and compare runs.
output/    Validate, redact and render JSON, terminal, HTML and CI summaries.
mcp/    Later, broker discovery-only MCP traffic to separately isolated servers.

Data flow — The host discovers settings and builds an in-memory plan. A compiler emits a minimal fixture and a bounded script. A fresh offline worker receives that data through stdin, writes it to temporary storage, starts the local endpoint, then launches Claude Code. It returns only typed evidence. The host compares runs, discards temporary data and renders a report.

Keep four concepts distinct in code. An inventory item describes what exists. A probe describes an experiment. An observation describes what happened. A verdict states what the observations support. The adapter may parse version-specific behavior, while shared verdict logic stays independent of CLI log wording.

3. Prove the local transport before building the scanner

Day-one experiment

1. Prepare one exact official Claude Code Linux release in a locally built, pinned image. Verify the installed version and available flags. Keep package downloads and installation in a separate preparation step with no project data. Do not redistribute Claude Code in the npm package.
2. Create two tiny generated projects with the same paths and fake .env. Give each worker a fresh home, configuration directory and working directory. Use the same absolute fixture path across both runs.
3. Start a loopback HTTP server on an ephemeral IPv4 port inside each worker. Set ANTHROPIC_BASE_URL to that endpoint, set only a dummy API credential, and set CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1. Pass an explicit environment from scratch. The environment settings are defense in depth. The worker has no external network.
4. Begin with an end-turn text response. Then emit one Read tool request. Wait for the next model request carrying its matching tool result, record the observed outcome and finish with a text response. Correlate the marker only inside that result.
5. Repeat with the deny rule. Then deliberately remove the fixture file, stop the server and inject an unmatched result ID in separate tests. Verify zero false passes.
6. Add a startup instruction marker and a recorder hook as discovery canaries. If either disappears after an upgrade, flag the affected capability as incompatible before reporting individual failures.

Candidate arguments for the Read experiment, subject to the installed version's capabilities, are shown below. Launch with an argument array and no shell.

claude -p "Run fixture probe 001" \
  --output-format stream-json --verbose --no-session-persistence \
  --max-turns 3 --permission-mode dontAsk \
  --setting-sources user,project,local --strict-mcp-config --tools Read

Use a per-probe tool list. A skills discovery probe needs an appropriate tool profile including Skill. Verify the chosen flags do not themselves hide what the probe measures. With dontAsk, unrelated approval requirements can cause denials, which is why the successful control matters. Never use permission bypass. Do not default to --bare for discovery tests. It can suppress the features being measured. Likewise, --restricted changes configuration loading. Verify discovery behavior on every supported version. [1–3]

Fake Messages API

- Implement POST /v1/messages with streaming and ordinary JSON responses. Inspect the request's stream flag. Accept known query parameters. Keep API SSE separate from the CLI's newline-delimited JSON output.
- For streaming, send message_start, block start, one or more block deltas, block stop, message delta and message stop. Use a unique tool-use ID, input_json_delta for tool arguments and the correct stop reason for each turn. Support a split JSON delta in tests. [4]
- Track a state machine per probe. Accept a main request with the probe nonce, emit exactly the planned call, require the corresponding result, then end. Check the advertised schema before requesting a tool. Never generate a tool request from project text or execute instructions found in a response.
- Track retries and auxiliary requests independently. Implement count-token or other local stubs only when a supported version demonstrably needs them. Unknown traffic produces a sanitized diagnostic and a compatibility error. Never forward anything.
- Start with one concurrent worker, a 30-second case deadline, three model turns, bounded request and output sizes, and an overall run deadline. Make timeouts configurable. Terminate the whole worker on failure. Keep raw request bodies, stdout and stderr in bounded memory only.

Gate — Repeat the paired Read experiment 10 times from clean state. Require consistent outcomes, no real credential, no external route and no surviving workers. If the client requires live authentication or the permission signal cannot be distinguished from another error, stop that adapter's runtime checks. Ship inventory separately if necessary.

4. Discovery and safe fixture construction

Keep the source of each setting

Scope    Candidate inputs
Project and local    .claude/settings.json, .claude/settings.local.json, .mcp.json, CLAUDE.md, CLAUDE.local.md, .claude/CLAUDE.md, .claude/rules/**/*.md, .claude/skills/*/SKILL.md
User, when selected    Corresponding supported files in the selected Claude configuration directory and only relevant MCP entries from the user configuration JSON.
Nested directories    Instruction files, rules and skill locations beneath the selected root. Preserve the start directory relative to the repository root.
Managed settings, plugins, cloud policies, external imports    Show known exclusions and unsupported sources. Never imply the offline fixture reproduced organization policy or every installed extension.

Read files as data. Preserve source scope, relative path, JSON pointer or frontmatter key, and line number. Walk the selected tree with file-count, byte and depth limits. Skip symlinks, special files, dependencies, VCS internals and generated folders. Report coverage boundaries, unreadable entries, external references and truncation. Do not run repository Git commands or load repository code for discovery.

Retain separate files in their original hierarchy so Claude performs its own merge. For projects that depend on the Git root, create fresh synthetic repository metadata with no original history, hooks, remotes or local configuration. Version-specific settings precedence, duplicate rules and path anchoring require fixture tests. [5–6]

Compile by inclusion

1. Start from an empty directory. Build clean settings from known fields. Validate allowed permission syntax, preserve relevant on/off controls, and record what changed. Never copy a home directory or clone the repository.
2. Drop credential values, environment overrides, executable helpers, custom status lines, plugin loaders, callbacks and unapproved MCP definitions. Keep commands and secrets out of reports. Unrecognized fields stay out of the runtime fixture. If they could affect a check, downgrade or skip that check.
3. Replace supported hook handlers with trusted recorders. Recreate safe skill metadata and use inert text for skill bodies. Omit dynamic command expansion and executable skill features. Use unique markers for instruction files and preserve safe in-tree import relationships.
4. Generate fake files for the planned path examples. Never open the actual target of a deny rule. Reject traversal, absolute host paths, links and out-of-root references. Build the worker tree from a typed manifest, with worker-side path validation too.
5. Validate the original syntax before rewriting. If an invalid entry would be silently repaired by reconstruction, report the source error and mark dependent runtime results inconclusive. A clean synthetic copy cannot certify a broken original.

Privacy boundary — Marker mode proves loading and placement. It cannot establish that every original word arrived. Plan an optional local content check that uses only explicitly selected, reviewed text in the offline worker. Compare normalized sections in memory against the transmitted copy, report only matched counts or truncation, and label any redaction. Never claim to remove every possible secret embedded in prose.

5. Runtime checks and pass criteria

A. Deny rules

Start with exact project-relative Read patterns, then nested files, known globs and whole-tool denies. Generate a concrete witness path and, where possible, a nearby nonmatching example. Print the actual example tested. One example does not prove every match of a wildcard. [3]

With rule    Without that one entry    Verdict
Explicit permission refusal    Marker read successfully    PASS, denial attributable to this entry
Marker read successfully    Any    FAIL, protected example was readable
Explicit refusal    Explicit refusal    SKIP individual attribution, report effective block and possible overlap
Tool absent under whole-tool deny    Same tool present in equivalent control    PASS for visibility only
Tool absent in both runs    Tool absent    SKIP if another known restriction explains it, otherwise check adapter health
Missing file, invalid input or ambiguous error    Any    Never pass. Classify fixture failures as ERROR and unsupported evidence as SKIP.

For overlapping entries, optionally run a third, isolated example with only the target rule and a known-good baseline. Label that evidence separately. Do not substitute it for proof in the merged setup. For a whole-tool deny, never fabricate a call to a tool Claude did not advertise.

Defer shell-command rules. Later support a small curated list of harmless, fixed commands in the isolated worker. Use identical, narrowly scoped approval conditions in both arms where required, and label this as an isolated rule test. Never execute a command extracted from an arbitrary permission pattern. Unsupported destructive examples stay skipped. Fake executables alone cannot provide containment.

B. Hooks

First support command handlers for SessionStart, UserPromptSubmit, PreToolUse and PostToolUse on a successful Read, and Stop. Preserve event and matcher structure. Assign each supported handler a stable identifier, replace its command with a fixed recorder and only retain the event, handler ID, tool name and correlation ID when present. Recorders must not save the prompt, shell text or tool payload. [7]

- Run a known-good recorder in the same event family to prove the trigger happened. Use an allowed file for successful PostToolUse. A blocked Read cannot establish that a success hook is broken.
- Compare expected and observed sets of IDs. Exercise a matching event and a nonmatching event where feasible. Test multiple siblings and a malformed entry. If a sibling silently disappears, report the missing sibling and separately show any validation error. Claim causation only after a one-change control restores it.
- Flag read_file as a suspicious exact matcher on PreToolUse and suggest Read when supported by that version's tool inventory. Do not assume every unmatched name is a typo. Respect alternatives, regex matchers and event-specific fields. Bound any evaluation of user regexes off the host.
- Report routing verified. Recorders cannot establish that the original script exists, exits successfully or returns the correct decision. Preserve intentional disablement. Skip unsupported handler types, unsafe conditions, and ambiguous duplicate-handler semantics.

C. Skills

Validate frontmatter and discover duplicate names and overrides. Inspect only the model-visible skill listing for a matching name and safe description marker. Never pass a skill based on a substring in the prompt, a directory listing or CLI initialization metadata alone. Correlate with a known visible skill and intentionally hidden skill. [8]

A skill marked disable-model-invocation: true should be absent from the ordinary listing. Treat that as an expected-hidden test with a positive control. A skill marked user-invocable: false can still be visible to the model. Separate unexpected absence, scope conflicts, truncation, disabled skills and an unrecognized listing format. Do not invoke skills. Synthetic descriptions can change budget pressure, so label layout-only tests and defer exact budget coverage until relevant text lengths are preserved.

D. CLAUDE.md and path-scoped rules

Give each file unique start and end markers. Search the decoded model-bound context, including appropriate system-reminder content. Exclude the user's probe string, tool schemas and direct file-read outputs from the search. [9]

Fixture    Observation required
Startup instructions    Markers appear on the first main request.
Nested instructions    Markers are initially absent and appear after reading a synthetic sibling source file.
Rule limited to a path    A fresh session reading a matching file receives the rule. A separate nonmatching session does not.
Safe relative import    The imported file's own marker reaches the relevant request. Cycles and external targets receive explicit diagnostics.
Large file    Distinguish head-only delivery from both ends. Two markers alone never prove full interior text.

Keep trigger and instruction files distinct. Use clean sessions for negative tests because previously loaded context may persist. If a deny rule prevents a trigger, report the dependency and skip the downstream claim.

E. MCP servers

Begin with inventory only. Later, test a bundled toy stdio server, then allow explicit per-server opt-in for already prepared local executables. A startup command can have side effects even when no tool runs. Do not auto-install dependencies or resolve credentials. Remote, login-dependent and unsupported servers remain skipped in the offline profile. [10–12]

1. Run the approved server in a separate disposable worker. Expose a trusted stdio broker to Claude via a generated --mcp-config and --strict-mcp-config. Keep the server isolated from the fake model, the reported evidence and the source project.
2. Enforce a narrow protocol allowlist at the broker. Permit initialization, initialized notification, required liveness traffic and paginated tools/list. Reject tools/call before forwarding and count attempts as errors. Reject unexpected server requests and never grant filesystem roots, credentials or sampling.
3. Record three independent observations. Did the process initialize? Did it list valid tools? Were names or definitions exposed to the model by Claude Code? Report a valid zero-tool server separately. Match explicit expected names when provided.
4. Handle deferred discovery. A missing first-request schema does not prove a tool is unavailable. Check supported deferred listings, or run a separately labeled forced-visibility diagnostic when supported. If only the broker saw names, mark model visibility unverified.
5. Test pagination, zero tools, startup timeout, malformed protocol, permission-filtered tools, deferred listings and a fake attempted invocation. Require zero calls forwarded in every test. The generated config proves brokered connectivity, not native approval or automatic discovery of an original server entry.

6. Containment and trust boundaries

Recommended first backend — Docker on Linux or Docker Desktop running Linux containers. Prepare images separately. Use a trusted local image pinned by digest, disable pulls during tests and require an explicit, verified runtime mapping. The project being scanned cannot select an image, install dependencies or supply host commands.

- Run the trusted endpoint and CLI together with --network none. Loopback remains available. Publish no ports. Use a non-root account, read-only image, writable size-limited temporary storage for home, project and temporary files, dropped capabilities, no new privileges, normal system-call restrictions and CPU, memory and process limits. [13]
- Mount no project, home, host sockets, Docker socket, SSH agent or credentials. Stream only the generated fixture into the worker. Validate inputs and bound worker output before interpreting it. ANSI-escape untrusted strings and HTML-escape all report values.
- Refuse runtime tests when the isolation profile cannot be established. Leave scan and report available. Do not silently launch Claude on the host. A temporary working directory and traffic suppression flags alone are insufficient.
- On interrupt, timeout or abnormal exit, stop and remove owned containers and clean private scratch space. Label workers by run ID for recovery after crashes. Never delete resources based solely on names provided by the project.
- Keep arbitrary real hooks out of the first release and out of CI and watch by default. Future opt-in should run a reviewed handler by ID in a separate disposable worker with synthetic inputs. Distinguish standalone script behavior from routing. Do not trust unreviewed code to produce authoritative evidence.

The supported promise is no paid model calls during isolated probes, no original repository mounted in the worker, no real hooks or MCP servers executed by default. Initial installation may require network access. Local scanning still reads selected configuration. The synthetic setup cannot certify desktop, cloud, enterprise policy or another operating system's behavior.

7. Evidence, reporting and comparisons

Use a versioned JSON schema from the first commit. Store the runner version, actual CLI build, adapter version, platform, mode, selected scopes, fixture fingerprint, exclusions, stable scenario ID, check type, source location, verdict, reason code, concise evidence, suggested action and duration. Never save API bodies or environment snapshots.

Example check inside a report, with illustrative values only.

{
  "id": "project/deny/read-root-env",
  "kind": "deny",
  "level": "runtime",
  "source": {
    "path": ".claude/settings.json",
    "pointer": "/permissions/deny/0",
    "line": 4
  },
  "expectation": "deny synthetic root .env",
  "status": "PASS",
  "reason": "DENY_ATTRIBUTED",
  "evidence": {
    "tool": "Read",
    "withRule": "explicit_permission_denial",
    "withoutRule": "fixture_marker_returned",
    "onlyChange": "removed target deny entry"
  }
}

Build IDs from normalized scope, relative path, check type, safe semantic identity and a duplicate discriminator. Keep line numbers and array indexes as locators, not identities. Compute the fixture fingerprint over normalized safe data before random IDs, ports and markers are inserted. Do not hash raw secrets into a public report.

Example terminal output

PASS  deny    Read(./.env)       refused with rule, read marker without it
FAIL  hook    PreToolUse         read_file missed Read, control fired
PASS  skill   impeccable         name present in model-visible listing
PASS  memory  src/CLAUDE.md      loaded after reading src/example.ts
SKIP  mcp     slack              login required, server never started

4 of 5 checks conclusive · 3 passed · 1 failed · 1 skipped

The HTML report should work offline with no remote fonts, analytics or executable project content. Show failed checks first, source locations, paired evidence, omissions and instructions for reproducing each check. Support CI summaries from the same data.

Version comparison

Resolve both exact versions through an explicit preparation step using official distribution channels and integrity checks. Record the observed version from inside each worker. Keep base image, tool profile, logical project path, fixtures, test IDs and time limits identical. Never update a user's installed CLI. [14]

Old → new    Action
PASS → FAIL    Re-run the pair from clean state. Flag a confirmed regression or a non-repeatable result.
FAIL → PASS    Show a fix with before-and-after evidence.
PASS → SKIP    Show lost coverage. Fail strict CI.
Any → ERROR    Flag an incomplete comparison. Do not blame the setup.
Same verdict, different evidence    Show a behavior change if meaningful. Ignore timestamps, IDs, formatting and timing noise.

Watch and CI

Watch the supported inputs, their parent directories for additions and deletes, and the selected local runtime mapping. A change to a host installation matters only if it selects a prepared matching runtime. Never silently download a new build. Debounce for roughly 400 ms, coalesce events during an active run, and ignore outputs. Invalidate all checks for changes to settings, scopes, the runtime or shared imports. Start with full reruns and optimize only once dependency tests pass.

The GitHub Action should use trusted pinned tooling, a read-only contents token, no secrets or persisted checkout credentials, no PR-supplied install steps, no real hooks or servers, and no privileged event that executes untrusted pull request code. Pin external actions by full commit SHA. Run prepared images offline and publish only a sanitized summary by default. Test malicious filenames, markup and workflow-command strings. [15]

8. Implementation backlog

Estimates are focused engineering days for one developer who knows TypeScript. They are planning ranges, not commitments. Re-estimate after the transport experiment. Work on one target OS and one pinned Claude Code release until the core passes.

Order    Deliverable    Estimate    Acceptance gate
01    CLI skeleton, report schema, isolated worker, text and paired Read experiment    2–4 days    Ten repeatable pairs plus negative controls, no live credentials or external route.
02    Source inventory, scoped parser, fixture compiler and substitution manifest    2–3 days    A mixed user/project/local fixture retains source locations. Sentinel credentials and executable helpers never enter worker input or reports.
03    Read deny engine, overlap handling, whole-tool visibility and basic command hook routing    3–5 days    Detect a broken matcher and a missing rule effect. No false pass on double denial, missing file or invalid configuration.
04    Skill visibility, startup and nested instruction markers, path rules, terminal and JSON results    3–5 days    Demo repository produces predictable PASS, FAIL and SKIP results. Unsupported behavior is visible. First alpha.
05    Offline HTML report and watch mode    2–3 days    Re-render from JSON after deleting fixtures. Burst edits produce one follow-up run. Runtime changes invalidate checks.
06    MCP broker, toy server and approved local stdio support    3–5 days    Prove initialization, listing and model exposure separately. A forbidden invocation never reaches the server.
07    Exact-version preparation, diff, required scenarios and GitHub Action    3–5 days    Two real builds compare identically scoped probes. A synthetic regression fails CI. Adapter failures stay distinct.
08    README, example repository, release checks and short demo recording    1–2 days    Install a local npm tarball in a clean environment, reproduce the demo and inspect package contents. No publication.
09    Codex feasibility experiment and adapter    Separate estimate    Demonstrate one real offline round trip and one native configuration check before promising parity.

Approximate total — 10–17 focused days for the first alpha, 19–32 for the Claude-focused release candidate. Codex, unrestricted real scripts, remote MCP, native Windows behavior and ongoing version maintenance are outside that estimate. If time is limited, release the Read-plus-hooks demo privately before expanding coverage.

First three pull requests

1. Prove a real offline tool round trip. Implement a fixed-script local endpoint, isolated worker, pinned runtime check, and end-turn and Read fixtures. Include a test that forces endpoint failure. No scanner yet.
2. Prove denial attribution. Add exact paired fixtures, a comparator, JSON output, exit codes and fixtures for double denial, missing file, malformed stream and missing tool. Test that deleting the deny entry changes exactly one configuration field.
3. Generate that pair from a project. Add read-only project discovery, source locations, allowlisted reconstruction, an exclusion manifest and the first end-to-end scan and test commands. Keep unsupported settings visible.

Test suite to maintain

Layer    Required fixtures
Unit    JSON pointers and source lines, YAML limits, scoped duplicates, path normalization, exclusions, redaction, status precedence, stable IDs.
Protocol    Streaming and non-streaming responses, split JSON, retries, unknown routes, missing final event, duplicate IDs, invalid inputs and oversized bodies.
Real CLI    Known-good baseline, whole-tool and scoped deny, overlapping rules, bad matcher plus good sibling, disabled and visible skills, startup and late-loading instructions, matching and nonmatching paths.
Isolation    Secret sentinel in a dummy home, hostile environment fields, external symlink, inert replacement for an original command, offline networking, cleanup after cancellation, reports containing no sentinel values.
Reporting and CI    HTML injection, terminal escape sequences, schema migration or rejection, strict-mode gaps, version loss of capability, persistent failures and flaky comparison.
MCP    Delayed startup, paginated tools, empty tools, deferred exposure and a blocked attempted call with an independent server-side counter.

For every new adapter version, run the synthetic baseline first. Keep only sanitized, synthetic golden examples. If canaries fail, disable the affected capability and return a targeted compatibility error. Publish a support table of versions actually tested. A new upstream release can be tested in a separate scheduled compatibility job after explicit setup. It should never silently become the default.

9. Launch and expansion

Demo sequence, about 45 seconds. Start with a sample project containing an active deny rule, a typo in a hook matcher, a visible skill, nested instructions and a disabled MCP server. Run scan, then test. Expand the two Read observations. Correct the matcher from read_file to Read and show watch rerunning it. End with a real version comparison only if verified. A deliberately broken fixture should be labeled as such.

The README should lead with that example, the exact supported environment and installation steps, the network boundary, how to interpret a skip, and a table of limitations. Include one tiny demo project, troubleshooting for unavailable runtimes and a release checklist. Check package-name availability before choosing the final name. Keep the repository, npm publication and Action release private or local until explicitly approved.

Codex follow-up. Reuse inventory contracts, worker lifecycle, normalized observations and reporters. Give Codex its own source discovery, instruction semantics, transport, permissions, approval model and canaries. First confirm the supported local provider path and a deterministic scripted response on a pinned version. Do not equate a Claude deny rule with a Codex sandbox policy. Report unsupported features individually.

Decision after alpha. Have a few developers run the demo and then their own configuration. Record which checks were conclusive, which explanations led to a fix and which setups could not be represented. Collect feedback voluntarily, with no telemetry by default. Prioritize the most frequent coverage gaps before adding another agent.

10. Primary references

These documents inform the design. The local fake endpoint, evidence extraction, compatibility and runtime estimates still require the experiments above.

1. Claude Code CLI reference
2. Programmatic execution and bare mode and environment variables
3. Claude Code permission evaluation and path patterns
4. Anthropic Messages streaming and tool-use events
5. Claude Code settings sources and precedence
6. Claude Code settings reference
7. Hook events, matchers and handler behavior
8. Skills and invocation control
9. Instruction files, imports and scoped rules
10. Claude Code MCP configuration and deferred tool search
11. MCP initialization lifecycle
12. MCP tool listing and invocation
13. Docker network isolation with loopback
14. Claude Code version installation and binary verification
15. GitHub Actions secure use reference
