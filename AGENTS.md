# AGENTS.md

<!-- agents-md-version: 1 -->

## CRITICAL

- MUST: Use `npm ci` for a clean install; `package-lock.json` mandates npm.
- MUST: Run `npm run check` before committing.
- MUST: Run `npm test` before opening a PR.
- MUST: Use `npm install` or `npm uninstall` to change dependencies; commit both package files.
- NEVER: Use yarn, pnpm, or bun in this repository.
- NEVER: Edit `skills/linear-axi/SKILL.md` directly; run `npm run build:skill` after changing `src/skill.ts`.
- NEVER: Run `npm publish`; the package is private. A tag makes a GitHub release with the packed command.
- NEVER: Run `npm run demo` without approval; it creates Linear projects, issues, and comments.
- NEVER: Inspect or log tokens, API keys or the files of saved accounts.
- NEVER: Force push (`git push --force`, `git push -f`) to shared branches.
- ON FAIL: Read the first complete error before retrying; verify Node.js 24+ and the command recovery below.
- ON FAIL (check): Run the reported syntax check, skill build, or test target directly, fix it, then rerun `npm run check`.
- ON FAIL (test): Run `node --test test/cli.test.ts` or the relevant single test file.

## Domain & Context

- Goal: Give agents of any harness compact, safe access to Linear from the shell.
- Type: CLI/Tool
- Stack: TypeScript ESM using `axi-sdk-js` and `@modelcontextprotocol/sdk`.
- License: MIT
- Key Terms:
  - `AXI`: Agent eXperience Interface; CLI behavior optimized for software agents.
  - `TOON`: Compact structured output rendered by `src/format.ts`.
  - Repo project: Linear project binding stored in `.linear-project` at the Git root.

## Data & State

- Repo binding: `.linear-project`, written by `linear-axi init`.
- Accounts: `src/named-connections.ts` saves them in the user configuration directory; never inspect its contents. Only the user changes them: keep `requirePerson` before each change, and do not document a variable or flag for agents that selects an account.
- Text edits: a description or a document is saved only as an edit of the text that the caller read (`src/commands/text-edit.ts`).
- MCP endpoint: `[mcp_servers.linear].url` in the Codex config, overridden by `LINEAR_AXI_MCP_URL`.
- Generated skill: `src/skill.ts` -> `skills/linear-axi/SKILL.md` via `npm run build:skill`.

## Execution Context

- Run on: Host
- Runtime: Node.js 24 or newer.
- External services: Linear GraphQL API and Linear MCP endpoint.

## Commands

```bash
# install
npm ci                              # ON FAIL: verify Node.js 24+ and package-lock.json consistency
# test
npm test                            # ON FAIL: run node --test test/cli.test.ts first
# test:single
node --test test/cli.test.ts        # ON FAIL: inspect the first failing assertion and rerun this file
# check
npm run check                       # ON FAIL: fix the first syntax, generated-skill, or test failure
# build
npm run build                       # ON FAIL: fix the first TypeScript compiler error
# generate skill
npm run build:skill                 # ON FAIL: fix src/skill.ts, then rerun
# demo (requires approval, vhs, zsh, and Linear auth)
npm run demo                        # ON FAIL: cancel leftover demo resources, then verify vhs and zsh
```

## Structure

```
bin/                    # Local demo wrapper for the compiled entrypoint
docs/demo.tape          # Demo recording source
docs/demo.gif           # Generated demo (generated -- do not edit)
scripts/                # Skill generation script
skills/linear-axi/      # Generated agent skill (generated -- do not edit)
src/bin.ts              # Compiled executable entrypoint
src/cli.ts              # Runtime and router
src/api/                # Linear GraphQL operations
src/commands/           # Resource command handlers
src/lib/                # Shared CLI helpers
test/                   # Node test suites
package.json            # Scripts and package metadata
```

## Patterns

- **Module:** Use ESM `import`/`export`; never add CommonJS `require()` to source files.
- **Async:** Use `async`/`await` for asynchronous work.
- **Naming:** Use kebab-case TypeScript filenames, camelCase functions, and UPPER_SNAKE_CASE constants. Tests use `*.test.ts`.
- **Commands:** Keep resource routing in `src/commands/`; shared command behavior belongs in `src/commands/shared.ts`, lower-level helpers in `src/lib/`.
- **Errors:** Route user-facing failures through `usage` or `normalizeError`; render structured output with `renderToon`.
- **Skill:** Change shared skill content in `src/skill.ts`, then regenerate the committed skill.

## Testing Strategy

- Runner: Node.js built-in `node:test` via `npm test`.
- Location: `test/*.test.ts`; shared fixtures are in `test/fixtures/`.
- Coverage: No configured threshold.
- Conventions: Test an action through the real CLI process against `test/fixtures/linear-workspace.ts`, as `test/actions-cli.test.ts` does.

## Security

- Never log `LINEAR_AXI_MCP_TOKEN` or `LINEAR_MCP_TOKEN` values.
- Never read saved accounts or OAuth state from the user configuration directory.

## Env

- Node.js: `>=24` from `package.json`; CI uses Node.js 24.
- Optional configuration: `CODEX_CONFIG`, `LINEAR_AXI_AUTH_FILE`, `LINEAR_AXI_MCP_TOKEN`, `LINEAR_AXI_MCP_URL`, `LINEAR_MCP_TOKEN`.
- Local install: `npm ci`.

## Git

- Branch: `main` is the default; no repository-enforced naming convention.
- Commit: Use the observed conventional prefix and imperative subject, such as `feat: add command` or `fix(cli): handle error`.
- Hooks: None configured; run `npm run check` manually before committing.
- PR: Run `npm run check`; include regenerated `skills/linear-axi/SKILL.md` when `src/skill.ts` changes.

## CI

- Pushes: `.github/workflows/ci.yml` installs with `npm ci`, and runs `npm run check` on Node.js 24. The tests include an install of the packed command.
- Tags: After the check, the release job creates a GitHub release with the packed command.

## Tool Preferences

| Task         | Prefer       | Avoid           |
| ------------ | ------------ | --------------- |
| Search text  | `rg`         | `grep`          |
| List files   | `rg --files` | `find`          |
| Dependencies | `npm`        | yarn, pnpm, bun |
