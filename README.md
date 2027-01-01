# linear-axi

`linear-axi` is a command-line tool that gives coding agents compact, safe access to Linear: issues, projects, documents, comments, files and raw GraphQL. It runs in any shell and needs no agent extension and no MCP setup.

The project follows the [AXI](https://axi.md/) pattern: an Agent eXperience Interface. It started as a fork of [nikolauska/linear-axi](https://github.com/nikolauska/linear-axi).

![terminal demo](docs/demo.gif)

## Install

You need Node.js 24 or newer.

```sh
npm install -g https://github.com/alexshpunt/linear-axi/releases/latest/download/linear-axi.tgz
linear-axi --help
```

Run the same install command to update. The package is not in the npm registry.

To install from a checkout, run `npm install && npm link`.

### Agent skill

The package contains an [Agent Skill](https://agentskills.io), `skills/linear-axi/SKILL.md`, that teaches an agent the commands. To install the skill, use the [skill installer](https://github.com/vercel-labs/skills):

```sh
npx skills add alexshpunt/linear-axi -g
```

The repository is also a plugin marketplace for Claude Code and Codex. The plugin contains only the skill, so install the command too.

## Accounts

You add the accounts and select which one the agents use. Run these commands in your own terminal:

```sh
linear-axi accounts add Work            # asks for a personal API key
linear-axi accounts add Home
linear-axi accounts use Work            # the default account
linear-axi accounts use Home --project  # the account of this Git repository and its worktrees
linear-axi accounts list
```

The first account that you add becomes the default. `accounts reset` returns a repository to the default account. The selection belongs to the path of the repository, so select the account again after you move it. `accounts add` can also sign in through the browser (`--browser`, `--manual`) or add an installed Linear App (`--app`).

Agents can only read the active account with `linear-axi accounts`. A change of the account in a run without a terminal, or in a terminal of a known coding agent, is refused. If a login fails or an account is removed, no other account is used in its place. This prevents mistakes; it is not a security boundary against a program that has your user rights.

## Project setup

Run this once in a Git repository to select its default Linear project by id, name or slug:

```sh
linear-axi init --project "Roadmap"
```

The command writes `.linear-project` in the root of the repository. `issues list`, `issues create` and the dashboard then use this project. `--all-projects` ignores it.

## Commands

The form is `linear-axi <resource> <action>`. `linear-axi --help` shows the resources, and `linear-axi <resource> <action> --help` shows the flags of one action.

```sh
linear-axi                                            # dashboard of the current repository
linear-axi issues list --assignee me --all-projects
linear-axi issues view ENG-123 --full
linear-axi issues create --title "Fix auth" --team ENG --project "Roadmap"
linear-axi issues update --id ENG-123 --state Done
linear-axi projects list --query roadmap
linear-axi projects update --id <id> --summary "Updated scope"
linear-axi documents create --title "Spec" --team ENG --content-file spec.md
linear-axi comments create --issue ENG-123 --body "Ready for review."
linear-axi comments update --id <comment-id> --body "Merged."
linear-axi milestones list --project "Roadmap"
linear-axi cycles list --team ENG --type current
linear-axi labels list --team ENG
linear-axi labels create --name "Billing" --team ENG --parent "Area"
```

### Change a saved text

A change of the description of an issue or a project, or of a document, never overwrites the edit of another person or agent. The description of a milestone and the text of a comment have no such check.

```sh
linear-axi issues update --id ENG-123 --old "- [ ] Tests" --new "- [x] Tests"
linear-axi documents update --id <id> --patch-file edits.json
linear-axi issues update --id ENG-123 --description-file issue.md --text-version <version>
```

- `--old` and `--new` change one part. `--old` must match the saved text exactly once.
- `--patch-file` takes a JSON array of several edits. The `--help` of the action lists the edits.
- A complete text replaces a saved one only with `--text-version`. The value is the `textVersion` that `view` shows.

If the text changed after your read, the command saves nothing and tells you to read the text again. For an issue, Linear itself checks the edit against its current text. Linear has no such check for projects and documents, so the command reads their text again directly before the save.

### Search and directories

```sh
linear-axi search issues --query "SSH" --workspace acme --include-comments --limit 10
linear-axi search documents --query "Original request" --workspace acme
linear-axi resources list teams --query ENG --workspace acme
linear-axi resources view teams <UUID> --workspace acme
```

Search returns ranked objects, totals and cursors, but no complete bodies. A filter by team or project is exact for issues. For projects and documents the filter runs after the search, so the total stays the total before the filter and a page can be empty while more pages exist.

`resources list` and `resources view` read teams, users, labels, cycles, statuses, milestones, releases, views and attachments. Cycles and statuses need `--scope <team-id>`, milestones need `--scope <project-id>`.

`resources capabilities` and `resources invoke` are the transport for programs that embed `linear-axi`. `invoke` runs one operation of a fixed list, checks the input against its schema, and returns a receipt whose `effect` is `applied`, `not-applied` or `unknown`.

### Files

```sh
linear-axi assets upload --workspace acme --file report.pdf --issue ENG-123 --title "Report"
linear-axi assets download --workspace acme --url <private-asset-url> --output report.pdf
```

A file must be a regular local file of at most 25 MiB. Upload and attachment have separate results, so a failed attachment does not hide the URL of an uploaded file. Without `--issue` nothing is attached. Download accepts only `https://uploads.linear.app` and does not overwrite local files.

### Raw GraphQL

```sh
linear-axi api graphql --input-file request.json
linear-axi api graphql --workspace acme --input-file mutation.json
```

The file holds `query`, and optionally `variables` and `operationName`. A mutation needs `--workspace`. A query uses the workspace of the account without it. Use it for what the other commands do not cover.

## Output

The output is [TOON](https://github.com/toon-format/toon), which uses fewer tokens than JSON. Errors have a code and the next step:

```text
> linear-axi issues view ENG-404
error: issue not found: ENG-404
code: NOT_FOUND
type: The requested Linear resource was not found.
help[2]:
  Run `linear-axi issues list --query ENG-404` to search for the issue
  Run `linear-axi issues create --title "Title" --team "<team>"` to create a new issue
```

A mutation is never sent again automatically. When its result is unknown, read the object before you repeat the command.

### Rate limits

When Linear answers with a rate limit, all `linear-axi` processes that use the same saved account stop their requests until the cooldown ends. The error tells how long to wait.

## Configuration

The configuration folder is `${PI_CODING_AGENT_DIR:-~/.pi/agent}/config/linear-axi/`, also on a computer without Pi. It holds the accounts and two optional files:

- `.env` holds the credentials of a Linear App. Variables of the process win over it. `LINEAR_AXI_ENV_FILE` selects another file.
- `app-scope.json` holds the scopes of the App, for example `{ "scope": "read,write,comments:create" }`. The default is `read,comments:create`. `LINEAR_AXI_APP_SCOPE_FILE` selects another file. A new scope applies when the current token expires, and it can revoke other tokens of the App.

`LINEAR_AXI_MCP_URL` selects another Linear MCP endpoint. Without it the command reads `[mcp_servers.linear].url` from `~/.codex/config.toml` and then uses `https://mcp.linear.app/mcp`. `linear-axi --help` lists all variables.

Do not commit, print or copy the files of this folder.

## Development

```sh
npm ci
npm run check
npm run build
npm run build:skill
```

The source runs directly as TypeScript. `npm run build` writes the installed JavaScript to `dist/`. `npm run build:skill` writes `skills/linear-axi/SKILL.md` from `src/skill.ts`, and `npm run check` fails if they differ.

`src/cli.ts` routes the commands to `src/commands/`. `src/api/` holds the GraphQL operations, and `src/lib/` the shared helpers. The tests run the real command against a small Linear server in `test/fixtures/`.

A tag `v<version>` that matches `package.json` makes a GitHub release: `linear-axi.tgz`, and `circus-linear.tgz` for Circus. The second one uses the names of the commands of Circus ([scripts/circus-names.ts](scripts/circus-names.ts)) and contains its dependencies.

`npm run demo` renders `docs/demo.tape` with [VHS](https://github.com/charmbracelet/vhs). It creates real projects, issues and comments in Linear.
