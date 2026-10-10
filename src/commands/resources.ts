import { parseFlags, usage } from "../args.ts";
import { renderToon } from "../format.ts";
import { asArray, callAvailableTool, extractData } from "../lib/mcp-tools.ts";
import { resourceOperationCommand } from "./resource-operations.ts";
import { childrenCommand } from "./children.ts";
import type { Runtime } from "../types.ts";

// Each entry is a confirmed read-only MCP operation, not a user-selected tool name.
const LISTS = {
  teams: { tool: "list_teams", query: "query", parent: undefined, paginated: true },
  users: { tool: "list_users", query: "query", parent: "team", paginated: true },
  labels: { tool: "list_issue_labels", query: "name", parent: "team", paginated: true },
  cycles: { tool: "list_cycles", query: undefined, parent: "teamId", paginated: false },
  statuses: { tool: "list_issue_statuses", query: undefined, parent: "team", paginated: false },
  milestones: { tool: "list_milestones", query: undefined, parent: "project", paginated: false },
  releases: { tool: "list_releases", query: "query", parent: undefined, paginated: true },
  views: { tool: "list_custom_views", query: "query", parent: "team", paginated: true },
} as const;
const GETS = {
  teams: { tool: "get_team", key: "query" },
  users: { tool: "get_user", key: "query" },
  releases: { tool: "get_release", key: "id" },
  attachments: { tool: "get_attachment", key: "id" },
} as const;

function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("LINEAR_INVALID_RESPONSE");
  return value as Record<string, any>;
}

async function readTool(runtime: Runtime, name: string, args: Record<string, unknown>) {
  try {
    const result = await callAvailableTool(runtime, [name], args);
    if (result?.isError) throw new Error("LINEAR_RESOURCE_FAILED");
    return extractData(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/OAuth authorization required|authentication required|unauthorized/iu.test(message))
      throw new Error("LINEAR_AUTH_REQUIRED");
    if (error && typeof error === "object" && "toolUnavailable" in error)
      throw new Error("LINEAR_RESOURCE_UNSUPPORTED");
    throw new Error("LINEAR_RESOURCE_FAILED");
  }
}
/** Bounded API directory lookup and explicit resource reads using the existing MCP authorization. */
export async function resourceCommand(args: string[], runtime: Runtime): Promise<string> {
  if (args[0] === "children") return childrenCommand(args.slice(1), runtime);
  if (args[0] === "capabilities" || args[0] === "invoke")
    return resourceOperationCommand(args, runtime);
  const parsed = parseFlags(args, {
    boolean: ["help"],
    example: "resources list teams --query LPT --workspace alexshpunt",
  });
  if (parsed.help)
    return "usage: linear-axi resources <list|view> <teams|users|labels|cycles|statuses|milestones|releases|views|attachments> [id] --workspace <slug> [--query <text>] [--scope <parent>] [--limit 50] [--cursor <cursor>]\nusage: linear-axi resources capabilities --workspace <slug>\nusage: linear-axi resources invoke <approved-operation> --workspace <slug> --input-file <local-json-file>\ndescription: List/view are read-only API directories, not global full-text search. Cycles/statuses require a team; milestones require a project. Capabilities/invoke are internal schema-validated provider transport; the caller owns approval and resource verification.\n";
  const [action, kind, id] = parsed.positionals;
  const allowed = new Set([
    "positionals",
    "help",
    "workspace",
    "query",
    "scope",
    "limit",
    "cursor",
  ]);
  if (
    !["list", "view"].includes(action) ||
    !Object.keys(parsed).every((key) => allowed.has(key)) ||
    !/^[A-Za-z0-9_-]+$/.test(parsed.workspace ?? "") ||
    parsed.positionals.length > (action === "view" ? 3 : 2)
  )
    throw usage("invalid resource query");
  const config = Object.hasOwn(LISTS, kind) ? LISTS[kind] : undefined;
  const get = Object.hasOwn(GETS, kind) ? GETS[kind] : undefined;
  if (!config && !(action === "view" && get)) throw new Error("LINEAR_RESOURCE_UNSUPPORTED");
  const first = parsed.limit === undefined ? 50 : Number(parsed.limit);
  if (
    !Number.isInteger(first) ||
    first < 1 ||
    first > 50 ||
    (parsed.cursor !== undefined &&
      (!parsed.cursor || parsed.cursor.length > 1024 || /[\r\n]/.test(parsed.cursor)))
  )
    throw usage("invalid resource pagination");
  // Verify this principal's workspace before using any UUID supplied by another provider.
  const workspace = object(await readTool(runtime, "get_workspace", {}));
  if (workspace.url !== `https://linear.app/${parsed.workspace}`)
    throw new Error("LINEAR_IDENTITY_MISMATCH");
  if (action === "view" && get) {
    if (!id) throw usage("resource id is required");
    const detail = object(
      await readTool(runtime, get.tool, {
        [get.key]: id,
        ...(kind === "attachments" ? { format: "url" } : {}),
      }),
    );
    if (kind !== "attachments" && detail.id !== id) throw new Error("LINEAR_IDENTITY_MISMATCH");
    return renderToon({
      resource: { workspace: parsed.workspace, kind, data: JSON.stringify(detail) },
    });
  }
  if (!config) throw new Error("LINEAR_RESOURCE_UNSUPPORTED");
  if (["cycles", "statuses", "milestones"].includes(kind) && !parsed.scope)
    throw new Error("LINEAR_PARENT_SCOPE_REQUIRED");
  if (!config.paginated && parsed.cursor) throw usage("this directory does not accept a cursor");
  const data = await readTool(runtime, config.tool, {
    ...(config.paginated
      ? { limit: first, ...(parsed.cursor ? { cursor: parsed.cursor } : {}) }
      : {}),
    ...(config.query && parsed.query ? { [config.query]: parsed.query } : {}),
    ...(config.parent && parsed.scope ? { [config.parent]: parsed.scope } : {}),
  });
  const rows = (
    Array.isArray(data?.releases)
      ? data.releases
      : Array.isArray(data?.customViews)
        ? data.customViews
        : asArray(data)
  ).map(object);
  const info = Array.isArray(data) ? {} : object(data);
  const cursor = info.endCursor ?? info.cursor ?? info.pageInfo?.endCursor;
  const hasMore = info.hasNextPage ?? info.pageInfo?.hasNextPage ?? false;
  if (
    typeof hasMore !== "boolean" ||
    (hasMore && (typeof cursor !== "string" || !cursor || cursor === parsed.cursor))
  )
    throw new Error("LINEAR_INVALID_RESPONSE");
  if (action === "view") {
    const detail = rows.find((row) => row.id === id);
    if (!detail)
      throw new Error(
        hasMore || rows.length > first ? "LINEAR_LOOKUP_INCOMPLETE" : "LINEAR_NOT_FOUND",
      );
    return renderToon({
      resource: { workspace: parsed.workspace, kind, data: JSON.stringify(detail) },
    });
  }
  // Unfiltered parent lists are matched only within this returned page, with explicit coverage.
  const matching =
    config.query || !parsed.query
      ? rows
      : rows.filter((row) =>
          String(row.name ?? row.title ?? "")
            .toLocaleLowerCase()
            .includes(String(parsed.query).toLocaleLowerCase()),
        );
  return renderToon({
    directory: {
      workspace: parsed.workspace,
      kind,
      items: matching.slice(0, first).map((row) => ({
        id: row.id,
        title: row.name ?? row.title ?? row.key,
        ...(typeof row.url === "string" ? { url: row.url } : {}),
      })),
      hasMore: hasMore || matching.length > first,
      ...(hasMore ? { cursor } : {}),
      coverage: config.query
        ? "API directory query; searched fields follow the backend contract, not full text."
        : "Name matches within the returned parent list only.",
    },
  });
}
