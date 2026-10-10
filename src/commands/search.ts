import { parseFlags, usage } from "../args.ts";
import { renderToon } from "../format.ts";
import type { NativeSearchKind } from "../lib/native-search.ts";
import type { Runtime } from "../types.ts";

/** Search native Linear objects with the app authorization, without repo binding defaults. */
export async function searchCommand(args: string[], runtime: Runtime): Promise<string> {
  const parsed = parseFlags(args, {
    boolean: ["help", "include-comments", "include-archived"],
    example: 'search issues --query "SSH" --workspace alexshpunt',
  });
  if (parsed.help)
    return `usage: linear-axi search <issues|projects|documents> --query <text> --workspace <slug> [--limit 50] [--cursor <cursor>] [--team-id <UUID>] [--project-id <UUID>] [--parent-id <UUID>] [--include-comments] [--include-archived]\ndescription: Native GraphQL full-text search. Project/document scopes are post-filtered; totals are native totals before filtering.\n`;
  const kind = parsed.positionals[0];
  if (
    !["issues", "projects", "documents"].includes(kind) ||
    parsed.positionals.length !== 1 ||
    !parsed.query ||
    !parsed.workspace
  )
    throw usage("search requires a kind, --query and --workspace", [
      "Run `linear-axi search --help`",
    ]);
  const allowed = new Set([
    "positionals",
    "help",
    "query",
    "workspace",
    "limit",
    "cursor",
    "team-id",
    "project-id",
    "parent-id",
    "include-comments",
    "include-archived",
  ]);
  if (Object.keys(parsed).some((key) => !allowed.has(key)))
    throw usage("unsupported search flag", ["Run `linear-axi search --help`"]);
  if (
    parsed["parent-id"] !== undefined &&
    (kind !== "issues" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(parsed["parent-id"]))
  )
    throw usage("parent scope requires issues and a canonical parent UUID", [
      "Resolve the parent issue before native search.",
    ]);
  if (!runtime.searchClient) throw new Error("LINEAR_GRAPHQL_AUTH_REQUIRED");
  return renderToon({
    search: await runtime.searchClient.searchObjects({
      kind: kind as NativeSearchKind,
      term: parsed.query,
      workspace: parsed.workspace,
      limit: parsed.limit === undefined ? 50 : Number(parsed.limit),
      cursor: parsed.cursor,
      teamId: parsed["team-id"],
      projectId: parsed["project-id"],
      parentId: parsed["parent-id"],
      includeComments: Boolean(parsed["include-comments"]),
      includeArchived: Boolean(parsed["include-archived"]),
    }),
  });
}
