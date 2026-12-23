# agent-setup-test

Shows whether a specific Claude Code version applied a specific part of your setup.

It runs the real Claude Code CLI in an offline container against a scripted local endpoint. For a deny rule, it asks for the same file twice, with and without that one rule, and compares what happened.

```
FAIL  hooks    PreToolUse "read_file"       read_file missed Read, control fired
      .claude/settings.json:14  HOOK_MISSED
      Did you mean Read? Tool names are case-sensitive.
PASS  deny     Read(./.env)                 refused with rule, read marker without it
PASS  skills   impeccable                   name present in model-visible listing
PASS  memory   src/CLAUDE.md                loaded after reading src/ast-example.txt
SKIP  mcp      slack                        server never started
```

No model is called, so runs are free and repeatable.

## Status

First alpha. Tested with **Claude Code 2.1.357** on **linux/arm64** containers, from macOS with Colima. No other version or platform has been tested.

## Setup

You need Node 22 or later, Docker running Linux containers, and GnuPG.

```
npm install && npm run build
node dist/cli.js prepare            # downloads Claude Code, checks its signature and checksum, builds an image
node dist/cli.js test examples/demo
```

`prepare` is the only step that uses the network. The demo contains a deliberate typo in a hook matcher, so it exits with 1.

## Commands

| Command | What it does |
|---|---|
| `scan [dir]` | Lists what would be tested. Needs neither Docker nor Claude Code. |
| `test [dir]` | Runs the checks. |
| `prepare` | Builds the pinned image. |

Useful options for `test`: `--only deny,hooks`, `--scope project,local,user`, `--json`, `--out report.json`, `--strict`, `--verbose`, `--timeout 60`. User scope is off unless you ask for it.

## Reading results

- **PASS**: the expected behavior and its control were both observed.
- **FAIL**: direct evidence contradicts the expectation.
- **SKIP**: unsupported, or not provable. For example, two rules blocking the same file hide each other's effect. Every skip gives a reason.
- **ERROR**: the tool itself broke. This says nothing about your setup.

Exit codes: 0 passed, 1 failed checks, 2 invalid input or an error, 3 nothing conclusive or a gap in strict mode.

Settings files are checked first. Claude Code drops a whole file, deny rules included, over one hook with no command or one value of the wrong type. In `-p` mode with JSON output it prints nothing about it. Checks from a dropped file are skipped.

## What is sent to the container

Only a rebuilt fixture: known settings, safe rule patterns, hook matchers, file names, and markers in place of your text. Your project is never mounted. Hook commands are replaced with a recorder. Environment values, helper commands, MCP definitions and instruction text are never sent. The container has no network, no privileges and a read-only system. `test --verbose` lists everything omitted or replaced.

## Limits

| Area | Not covered |
|---|---|
| Deny rules | Bash and other command patterns, absolute and home paths, `[...]` patterns. One example is tested per pattern, not every match. |
| Hooks | Only `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop` command hooks, triggered by Read. Routing is verified, not whether your script works. |
| Skills | Listing only. Descriptions are replaced, so listing budget limits are not reproduced. |
| Instructions | Arrival of the start and end of each file, not every word. Nested `.claude` folders are not tested. |
| MCP | Listed, never started. |
| Everything else | Plugins, managed policy, and desktop or cloud behavior. |

A deleted rule leaves nothing to test, so this release cannot notice one that went missing.

## Development

`npm test` needs no Docker. `npm run test:gate` proves the core experiment, and `npm run test:cli` runs the rest against the real CLI. Run `prepare` again after changing worker code. The original design is in `docs/design.md`.

## License

MIT
