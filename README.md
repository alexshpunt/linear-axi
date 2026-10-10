# linear-axi

`linear-axi` is a command-line interface that lets coding agents work with Linear more easily than an MCP server by re-exporting the same functionality behind a new interface designed with care.

The project follows the [AXI](https://axi.md/) pattern: an Agent eXperience.

![terminal demo](docs/demo.gif)

## Install

### Pi extension

Install the pi package to register the native `linear_axi` tool and bundled Agent Skill:

```sh
pi install npm:@nikolauska/linear-axi
```

The tool accepts a command group as `action` and the remaining CLI arguments as `args`, for example:

```json
{ "action": "issues", "args": ["list", "--assignee", "me", "--limit", "25"] }
```

Pi provides the extension runtime, so no separate global CLI install is required for the native tool.

### Standalone CLI

Install it as a global command:

```sh
npm install -g @nikolauska/linear-axi
linear-axi --help
```

### Claude Code, Codex, and GitHub Copilot CLI plugins

Add and install the marketplace plugin:

```text
# Claude Code
/plugin marketplace add nikolauska/linear-axi
/plugin install linear-axi@linear-axi

# Codex
codex plugin marketplace add nikolauska/linear-axi
codex plugin add linear-axi@linear-axi

# GitHub Copilot CLI
copilot plugin marketplace add nikolauska/linear-axi
copilot plugin install linear-axi@linear-axi
```

The plugin installs the existing Agent Skill only. It does not install the `linear-axi` executable; install the CLI globally as shown above before using it.

### Portable Agent Skill

Agents that support [Agent Skills](https://agentskills.io) can also install the linear-axi skill with the [Vercel skill installer](https://github.com/vercel-labs/skills):

```sh
npx skills add nikolauska/linear-axi -g
```

Plugin and Agent Skill installs add agent guidance only. You still need access to a Linear MCP endpoint. The default endpoint uses OAuth; run `linear-axi auth login` when authorization is needed, or use the manual flow documented below for headless environments.

`-g` installs the skill globally. Drop `-g` to install it only for the current project.

To install the skill from a local checkout, run:

```sh
npx skills add . -g
```

To install the CLI directly from a checkout:

```sh
npm install
npm link
```

`linear-axi` requires Node.js 24 or newer. To test the pi package directly from a checkout, run `pi -e .`.

For global installs, run `linear-axi update --check` to see whether a newer release is available, or `linear-axi update` to upgrade.

## Configuration

By default, the CLI reads the Linear MCP URL from `[mcp_servers.linear].url` in `~/.codex/config.toml` and falls back to `https://mcp.linear.app/mcp` (current official remote MCP by linear).

The default remote Linear MCP endpoint uses OAuth. Run `linear-axi auth login`, open the returned URL, and the CLI will capture the localhost callback and save tokens automatically.

By default, shared app credentials are loaded from `${PI_CODING_AGENT_DIR:-~/.pi/agent}/config/linear-axi/.env`, and shared role personas are loaded from `${PI_CODING_AGENT_DIR:-~/.pi/agent}/config/linear-axi/personas.json`. Explicit process variables win over values in the shared `.env`. Set `LINEAR_AXI_ENV_FILE` or `LINEAR_AXI_PERSONA_CONFIG` to override either path; relative override paths resolve from the current working directory. Never commit or print the shared `.env`.

In a headless environment, run `linear-axi auth login --manual`, open the URL, copy the `code` from the failed localhost redirect, then finish with `linear-axi auth finish --code <code>`. Run `linear-axi auth logout` to remove the saved OAuth state; it is safe to rerun and does not unset bearer-token environment variables. Set `LINEAR_AXI_MCP_URL` to use a different MCP endpoint, or `CODEX_CONFIG` to read the URL from another Codex config file. Set `LINEAR_AXI_MCP_TOKEN` or `LINEAR_MCP_TOKEN` only when your endpoint expects a bearer token. Set `LINEAR_AXI_AUTH_FILE` to store OAuth state somewhere other than `${XDG_CONFIG_HOME:-~/.config}/linear-axi/oauth.json`.

### App scopes

App token requests use `LINEAR_AXI_TOKEN_SCOPE` when explicitly set. Otherwise they read the non-secret `${PI_CODING_AGENT_DIR:-~/.pi/agent}/config/linear-axi/app-scope.json`, for example `{ "scope": "read,write,comments:create" }`. `LINEAR_AXI_APP_SCOPE_FILE` selects another path. The file accepts comma-separated `read`, `write`, `issues:create`, and `comments:create`, without duplicates. Missing config keeps the default `read,comments:create`; malformed config refuses token exchange. Configured bearer tokens still take precedence.

Changing scopes does not silently replace a still-valid cached token. An operator must explicitly refresh the app authorization or wait for normal expiry. Requesting different scopes can revoke other app-actor tokens. Ask for approval before editing this non-secret file or refreshing with broader scopes. Do not read, print or copy the credential/cache files. Scope config contains permissions only, never credentials.

## Project setup

We store a `.linear-project` file to avoid having every new agent rediscover which Linear project the current coding project is for. Run this once from a Git repository to bind the repo to its Linear project by id, name, or slug:

```sh
linear-axi init --project "Roadmap"
```

## Native search and directory reads

```sh
linear-axi search issues --query "SSH" --workspace alexshpunt --include-comments --limit 10
linear-axi search projects --query "pi-agent-ide" --workspace alexshpunt
linear-axi search documents --query "Original request" --workspace alexshpunt
linear-axi resources list teams --query LPT --workspace alexshpunt
linear-axi resources view teams <UUID> --workspace alexshpunt
linear-axi resources children --workspace alexshpunt --parent-id <UUID> --limit 50
linear-axi search issues --query "SSH" --workspace alexshpunt --parent-id <UUID> --include-comments
```

Native search returns ranked object identities, server totals and continuation cursors, not full bodies or invented snippets. Its app authorization is separate from MCP OAuth. Issue `--team-id` and `--project-id` use hard API filters. Linear applies issue filters to candidate windows after pagination, so a window can contain no scoped matches and still have another page. AXI verifies the same unfiltered candidate window to keep its real continuation cursor; it never returns the outside issues. Projects/documents are post-filtered when scoped: totals stay the server totals before filtering, and empty pages may still have a cursor. Pages are bounded to 50 items; rate-limit and permission errors use safe codes. No repo binding silently narrows these explicit workspace queries.

`resources` verifies the MCP principal's workspace first. It supports API directory queries for teams, users, labels, custom views (`views`) and releases, plus name matching within returned cycle/status/milestone parent lists. Cycles/statuses require `--scope <team-id>`; milestones require `--scope <project-id>`. `resources view` reads a selected card or metadata row without crawling its links. Attachment UUID reads use `get_attachment`'s URL format, so the caller can delegate content to its normal Read provider. It never forwards credentials to that URL. Unsupported operations/scopes and incomplete lookups are explicit failures. These list/view commands add no mutations or global index.

## Internal resource-provider transport

Provider extensions can read the available approved operation schemas with `linear-axi resources capabilities --workspace <slug>`. Its TOON `capabilities.items` rows contain `name`, JSON-encoded `inputSchema`, and JSON-encoded `annotations`. This is transport metadata, not another agent-facing Linear tool family.

`resources invoke <approved-operation> --workspace <slug> --input-file <local-json-file>` accepts only the fixed 68-operation catalog. It verifies the MCP principal's workspace, validates the input against the advertised JSON Schema, and calls the method once. Unknown methods/fields, invalid types/enums/formats, empty identities and malformed schemas fail before dispatch. Input must be a local regular UTF-8 JSON file of at most 2 MiB; symlinks are refused. Validation never coerces values, fills defaults or drops fields.

The TOON `invocation` receipt has `workspace`, `operation`, `effect`, JSON-encoded `data`, and an optional safe error code. A preflight failure uses the normal CLI error path with a safe `LINEAR_*` message. A read failure is `not-applied`; any mutating failure after dispatch, including a backend error result, is `unknown`. No operation is replayed. Full successful resource data is preserved. Raw failure bodies, credentials and headers are not returned.

The calling provider must obtain target-specific permission for destructive actions and verify saved identities/content. Advertised annotations do not grant approval or change AXI's fixed read/mutation classification. An operation listed by the backend may still be unavailable to that principal. No repo default silently narrows these explicit workspace requests.

## Private files

```sh
linear-axi assets upload --workspace alexshpunt --file report.pdf
linear-axi assets upload --workspace alexshpunt --file report.pdf --issue LPT-123 --title "Report"
linear-axi assets download --workspace alexshpunt --url <private-asset-url> --output new-report.pdf
linear-axi projects update --id <UUID> --description-file description.md
```

`assets` uses the existing app authorization, not MCP OAuth. It never asks for broader scopes. Upload requires a local regular file, refuses symlinks and files over 25 MiB, and preserves its bytes. Upload and optional issue attachment have separate effect receipts. Without `--issue`, no attachment or text is changed. A failed attachment keeps a completed upload's asset URL visible. Never repeat an uncertain operation blindly.

Private download sends authorization only to `https://uploads.linear.app`, refuses redirects and signed URL query strings, limits content to 25 MiB, and refuses local output overwrites. Token and signed PUT URLs never appear in receipts. This CLI group is not a new `linear_axi` action. Use its CLI when the installed tool does not advertise the group. A working Read or Search does not prove upload permission. Changing app scopes can revoke existing app tokens; ask first.

## Commands

The CLI is organized as `linear-axi <resource> <action>`. Most actions forward to a Linear MCP tool, then format the result for agents. Native object search uses the official GraphQL API through the configured app authorization. The shared AXI runtime owns top-level help, `-h`, version flags, unknown-command handling, the default dashboard frame, and the built-in `update` command. Run `linear-axi --help` for the top-level command list, `linear-axi <resource> --help` for grouped subcommand flags, or `linear-axi <resource> <action> --help` for the focused flag reference.

```sh
linear-axi
linear-axi init --project "Roadmap"
linear-axi auth login
linear-axi auth login --manual
linear-axi auth finish --code <code>
linear-axi auth logout
linear-axi issues list --assignee me --limit 25
linear-axi issues list --assignee me --all-projects
linear-axi issues list --fields id,title,state,assignee
linear-axi issues view LIN-123 --full
linear-axi issues create --title "Fix auth" --team ENG --project "Roadmap"
linear-axi issues update --id LIN-123 --state Done
linear-axi projects list --query roadmap
linear-axi projects view <id-or-slug> --full
linear-axi projects create --name "Roadmap" --team ENG
linear-axi projects update --id <id> --summary "Updated scope"
linear-axi teams list
linear-axi teams view <id-or-key> --full
linear-axi users list --query morris
linear-axi labels list --team ENG
linear-axi comments list --issue LIN-123
linear-axi comments create --issue LIN-123 --body "Ready for review."
linear-axi documents view <id>
linear-axi documents create --title "Spec" --team ENG --content-file spec.md
linear-axi documents update --id <id> --content "Updated"
linear-axi milestones list --project "Roadmap"
linear-axi milestones view --project "Roadmap" "Beta"
linear-axi milestones create --project "Roadmap" --name "Beta"
linear-axi milestones update --project "Roadmap" --id <id> --targetDate <yyyy-mm-dd>
linear-axi cycles list --team ENG --type current
linear-axi statuses list --team ENG
linear-axi update --check
linear-axi update
```

## Output behavior

The default `linear-axi` dashboard shows setup hints until the current Git repo is bound to a Linear project. Use `projects list` to find the project name, then save it with `init`.

```bash
> linear-axi
bin: ~/.local/bin/linear-axi
description: Agent ergonomic wrapper around the configured Linear MCP server. Prefer this over raw Linear MCP calls for Linear operations.
workspace: Acme
project: not initialized
repo: my-repo
status: No default Linear project is configured for this repository
help[4]: Run `linear-axi projects list` to find Linear projects,"Run `linear-axi init --project \"<project>\"` to bind this repo",Run `linear-axi issues list --assignee me --all-projects` to list your assigned issues across Linear,"Run `linear-axi <command> <subcommand>` — commands: auth, issues, projects, teams, users, comments, documents"
```

After initialization, the dashboard shows the configured repo project plus a project-scoped count of issues assigned to you instead of listing issue rows.

```bash
> linear-axi
workspace: Acme
project: Roadmap
repo: my-repo
issues: 3 assigned to me in project
```

If the saved default project is not found in the authenticated workspace, the dashboard reports the invalid default and suggests searching the current workspace or replacing `.linear-project`. Project-scoped commands fail with the same `VALIDATION_ERROR` before sending the stale project to Linear.

```bash
> linear-axi projects list --query roadmap --limit 25
count: 1 returned (more available)
cursor: next-page
projects[1]{status,name,id}:
  In Progress,Roadmap,p1
help[2]:
  Run `linear-axi projects list --fields id,name,status` to choose fields
  Run `linear-axi projects list --limit 25 --query roadmap --cursor next-page` to continue
```

Detail commands such as `issues view <id>` and `documents view <id>` return one item.

```bash
> linear-axi issues create --title "Fix auth" --team ENG --project Roadmap
issue:
  id: LIN-123
  title: Fix auth
  state: Todo
  project: Roadmap
  team: Engineering
  url: https://linear.app/acme/issue/LIN-123/fix-auth
```

```bash
> linear-axi issues view LIN-404
error: issue not found: LIN-404
code: NOT_FOUND
type: The requested Linear resource was not found.
help[2]:
  Run `linear-axi issues list --query LIN-404` to search for the issue
  Run `linear-axi issues create --title "Title" --team "<team>"` to create a new issue
```

Unknown commands and subcommands return structured usage errors with recovery hints instead of calling the Linear MCP server.

```bash
> linear-axi releases list
error: "Unknown command: releases"
code: VALIDATION_ERROR
help[1]: Run `--help` to see available commands
```

## Development

`src/cli.ts` is the runtime/router layer. It delegates top-level CLI behavior to `axi-sdk-js` while keeping one Linear command registry shared by the SDK entrypoint, the native pi extension in `src/extension.ts`, and the testable dispatcher. Resource command handlers live in `src/commands/`, with shared command behavior in `src/commands/shared.ts` and lower-level formatting, MCP, argument, and repo-project helpers in `src/lib/`.

```sh
npm run build:skill
npm run build
npm test
npm run check
npm run demo
```

Development source runs directly as TypeScript on Node.js 24. `npm run build` emits the JavaScript published from `dist/`; Oxlint and Oxfmt run through `npm run lint` and `npm run format`.

The committed `skills/linear-axi/SKILL.md` is generated by `npm run build:skill`; `npm run check` fails if it drifts from the shared skill source. The npm package includes `skills/linear-axi/`, so published releases ship the same installable Agent Skill documented in Install.

`npm run demo` renders `docs/demo.webm` from `docs/demo.tape` using [VHS](https://github.com/charmbracelet/vhs). WebM keeps the demo high resolution while using much less memory than GIF during generation. The tape uses the local executable path, so it can be regenerated from a checkout without installing `linear-axi` globally.
