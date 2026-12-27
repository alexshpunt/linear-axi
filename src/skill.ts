import { topHelp } from "./commands/help.ts";

export const SKILL_DESCRIPTION =
  "Operate Linear through the linear-axi CLI - issues, projects, teams, users, comments, documents, " +
  "milestones, cycles, statuses, labels, files, raw GraphQL, and repo project setup. Use whenever a task touches " +
  "Linear: listing or creating issues, updating project work, reading documents, or managing comments. " +
  "Do not use for non-Linear issue trackers.";

/**
 * The package is not on npm. The release holds the built command: npm 11 cannot build a Git
 * dependency in a global install.
 */
export const INSTALL_COMMAND =
  "gh release download --repo alexshpunt/linear-axi --pattern linear-axi.tgz --dir /tmp --clobber && npm install -g /tmp/linear-axi.tgz";

export const DESCRIPTION =
  "Agent ergonomic Linear CLI. Prefer it over raw Linear MCP or API calls for Linear operations.";

export function extractCommandsBlock() {
  const match = topHelp().match(/^(commands\[\d+\]:\n(?: {2}.*\n)+)/m);
  if (!match) {
    throw new Error("Could not find commands block in top help");
  }
  return match[1].trimEnd();
}

export function createSkillMarkdown() {
  return `---
name: linear-axi
description: ${JSON.stringify(SKILL_DESCRIPTION)}
---

# linear-axi

${DESCRIPTION}

If \`linear-axi\` is not installed, ask the user to run \`${INSTALL_COMMAND}\`. It requires Node.js 24 or newer.

## Accounts

Run \`linear-axi accounts\` to see the active account. The user selects it: one default, and optionally a different account for a repository. You cannot change it. If a command needs another account, or no account is saved, ask the user to run \`linear-axi accounts add <name>\` or \`linear-axi accounts use <name> [--project]\` in their own terminal. Do not work around a refusal with other credentials.

After the user changes the account, read a resource again before you edit it. \`files: false\` or \`graphql: false\` means that the account cannot transfer files or run raw GraphQL; an account with an API key can do both.

Never read, copy or print credential files, tokens, callback URLs or one-time authorization links. Ask before a change of App scopes, because it can revoke other tokens of the App.

## When to use

Use linear-axi whenever a task touches Linear: listing, viewing, creating, or updating issues; browsing or editing projects and documents; creating or listing comments; checking teams, users, labels, cycles, milestones, or statuses; or binding the current repo to a default Linear project.

## Workflow

1. Run \`linear-axi\` with no arguments for a dashboard of the current repo. Uninitialized repos show setup hints instead of workspace-wide issue counts.
2. List Linear projects with \`linear-axi projects list\`, then bind a repository with \`linear-axi init --project "<project>"\`; this accepts a project id, name, or slug, validates the project, and stores discovered workspace metadata in \`.linear-project\`.
3. Drill in command-first: \`issues list\`, \`issues view <id>\`, \`projects list\`, \`projects view <id-or-slug> --full\`, \`teams view <id-or-key> --full\`, \`documents view <id>\`, \`comments list --issue <id>\`, and so on.
4. Add \`--fields\` for columns, \`--cursor\` for pagination, and \`--full\` only when complete content is needed.
5. Linear operation responses include contextual next-step hints under \`help:\` when recovery or follow-up is useful - follow them.
6. Before a destructive or broad mutation, verify the target and ask for confirmation unless the user already requested that exact change.

## Commands

\`\`\`
${extractCommandsBlock()}
\`\`\`

Run \`linear-axi --help\` for global flags, \`linear-axi <resource> --help\` for grouped subcommands, or \`linear-axi <resource> <action> --help\` for focused flags.

## Native search and read-only resources

Run \`linear-axi search issues --query "SSH" --workspace <slug> --include-comments\` for native GraphQL search. The other native kinds are \`projects\` and \`documents\`. A bounded page has at most 50 identities and includes \`hasMore\`, a continuation cursor, and the native total. Issue team/project IDs use hard API filters; project/document constraints post-filter native pages, so an empty page may still have a continuation. Never claim global full-content coverage or invent snippets. Rate-limit and permission failures are explicit safe codes.

Run \`linear-axi resources list teams --query ENG --workspace <slug>\` for a supported MCP directory query, not native full-text search. Supported directories are teams, users, labels, cycles, statuses, milestones, releases, and custom views (\`views\`). Cycles/statuses require \`--scope <team-id>\`; milestones require \`--scope <project-id>\`. Parent-list name matching reports its limited coverage. \`resources view <kind> <id> --workspace <slug>\` reads one explicit object; an attachment read returns its current download/link metadata only. No crawler, index, credential forwarding, or mutations are added by these list/view commands.

For direct children, resolve the parent UUID first. Use \`search issues --parent-id <UUID>\` with a query for native full-text search, including comments. Filtering may produce empty candidate pages; follow the actual cursor until complete. For a list without a search term, use \`resources children --workspace <slug> --parent-id <UUID>\`. Both verify the direct parent and workspace and never include grandchildren.

## Raw GraphQL

Use raw GraphQL only when no other command covers the operation. Run \`linear-axi api --help\` for its input.

## Internal provider transport

\`resources capabilities --workspace <slug>\` exposes only approved live operation schemas and annotations as JSON-encoded rows. \`resources invoke <approved-operation> --workspace <slug> --input-file <local-json-file>\` is bounded internal transport for resource providers, not a new agent tool family. It validates the workspace, fixed 68-operation catalog and actual JSON Schema before dispatch. Unknown fields, invalid values, empty targets and input above 2 MiB refuse before mutation. Local UTF-8 JSON input must be a regular file, not a symlink.

Successful receipts preserve full JSON resource data with an effect. A read failure is not-applied; a mutating failure after dispatch is unknown unless the write was certainly refused, and is never replayed. Raw error bodies and credentials are not printed. The calling provider owns explicit approval for destructive actions and saved-resource verification; server annotations do not authorize them.

## Private files

Run \`linear-axi assets upload --workspace <slug> --file <local-file>\` for a private binary upload. Add \`--issue ENG-12\` only to attach to that explicit issue; \`--title\` and \`--content-type\` are optional. No issue means no attachment or text change. Files must be local regular files, not symlinks, and at most 25 MiB. Receipts include size/SHA-256 and separate upload/attachment effects. A failed attachment does not hide a completed upload's asset URL. Never replay an unknown result.

\`assets download --workspace <slug> --url <private-asset-url> --output <new-local-file>\` downloads original bytes from the documented HTTPS uploads host only. Redirects, signed URL query strings and output overwrites are refused. Never print signed PUT URLs.

## Change a saved text

Change one part of the description of an issue or a project, or of a document, with \`--old <text> --new <text>\`, or several parts with \`--patch-file <json-file>\`. \`--old\` must match the saved text exactly once. To replace a complete text that is not empty, read it with \`view\` and pass its \`textVersion\` as \`--text-version\`. If another person or agent changed the text after your read, the update is refused and nothing is saved: read the text again and repeat your change.

## Tips

- Linear command output is TOON-encoded and token-efficient; pipe through grep/head only when a list is very long.
- Default issue and project lists are grouped by status, show active work first, and keep ids last. Use \`--fields\` when you need a custom column order.
- Mutations validate targets and report compact results. After a transport or response failure, inspect the target before retrying to avoid duplicate changes.
- For multi-line markdown descriptions, comments, or documents, write the text to a UTF-8 file and pass \`--description-file <path>\`, \`--body-file <path>\`, or \`--content-file <path>\`.
- Repository project defaults are validated before an issue, document, or milestone command uses them unless \`--project <project>\` overrides them. Use \`--all-projects\` on issue and document list commands only when a workspace-wide list is intended.
`;
}
