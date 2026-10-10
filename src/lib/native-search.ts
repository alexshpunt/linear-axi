/** Full-text operations exposed by Linear's official GraphQL schema. */
export type NativeSearchKind = "issues" | "projects" | "documents";

/** A bounded native query. Team/project IDs are hard scope constraints, not ranking boosts. */
export interface NativeSearchInput {
  kind: NativeSearchKind;
  term: string;
  workspace: string;
  limit?: number;
  cursor?: string;
  includeComments?: boolean;
  includeArchived?: boolean;
  teamId?: string;
  projectId?: string;
  /** Canonical parent UUID. Includes direct children only, never descendants. */
  parentId?: string;
  signal?: AbortSignal;
}
/** Stable native identities plus server pagination. Totals are server totals before post-filtering. */
export interface NativeSearchPage {
  kind: NativeSearchKind;
  term: string;
  workspace: string;
  items: Array<{ id: string; title: string; url: string }>;
  hasMore: boolean;
  cursor?: string;
  totalCount: number;
  postFiltered: boolean;
  parentId?: string;
}

const FIELDS = {
  issues: "id identifier title url team { id } project { id } parent { id }",
  projects: "id name url teams { nodes { id } }",
  documents: "id title url project { id } team { id } issue { team { id } project { id } }",
} satisfies Record<NativeSearchKind, string>;

/** Build a fixed GraphQL query; user text is carried only in variables. */
export function nativeSearchQuery(input: NativeSearchInput): {
  query: string;
  variables: Record<string, unknown>;
} {
  if (
    !Object.hasOwn(FIELDS, input.kind) ||
    !input.term.trim() ||
    !/^[A-Za-z0-9_-]+$/u.test(input.workspace) ||
    (input.parentId !== undefined &&
      (input.kind !== "issues" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(input.parentId)))
  )
    throw new Error("LINEAR_INVALID_QUERY");
  const first = input.limit ?? 50;
  if (
    !Number.isInteger(first) ||
    first < 1 ||
    first > 50 ||
    (input.cursor !== undefined &&
      (!input.cursor || input.cursor.length > 1024 || /[\r\n]/u.test(input.cursor)))
  )
    throw new Error("LINEAR_INVALID_QUERY");
  const operation =
    input.kind === "issues"
      ? "searchIssues"
      : input.kind === "projects"
        ? "searchProjects"
        : "searchDocuments";
  const filter = {
    ...(input.teamId ? { team: { id: { eq: input.teamId } } } : {}),
    ...(input.projectId ? { project: { id: { eq: input.projectId } } } : {}),
    ...(input.parentId ? { parent: { id: { eq: input.parentId.toLowerCase() } } } : {}),
  };
  const hardFilter = input.kind === "issues" && Object.keys(filter).length > 0;
  return {
    query: `query NativeSearch($term: String!, $first: Int!, $after: String, $includeComments: Boolean!, $includeArchived: Boolean!${hardFilter ? ", $filter: IssueFilter" : ""}) {
  organization { urlKey }
  results: ${operation}(term: $term, first: $first, after: $after, includeComments: $includeComments, includeArchived: $includeArchived${hardFilter ? ", filter: $filter" : ""}) {
    nodes { ${FIELDS[input.kind]} }
    pageInfo { hasNextPage endCursor }
    totalCount
  }${
    hardFilter
      ? `
  candidates: searchIssues(term: $term, first: $first, after: $after, includeComments: $includeComments, includeArchived: $includeArchived) {
    nodes { id }
    pageInfo { hasNextPage endCursor }
    totalCount
  }`
      : ""
  }
}`,
    variables: {
      term: input.term,
      first,
      after: input.cursor ?? null,
      includeComments: input.includeComments ?? false,
      includeArchived: input.includeArchived ?? false,
      ...(hardFilter ? { filter } : {}),
    },
  };
}

function record(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("LINEAR_INVALID_RESPONSE");
  return value as Record<string, any>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("LINEAR_INVALID_RESPONSE");
  return value;
}
function scoped(node: Record<string, any>, input: NativeSearchInput): boolean {
  const projectId = node.project?.id ?? node.issue?.project?.id;
  const teamIds =
    input.kind === "projects"
      ? node.teams?.nodes?.map((item) => item.id)
      : [node.team?.id ?? node.issue?.team?.id];
  return (
    (!input.projectId ||
      (input.kind === "projects" ? node.id === input.projectId : projectId === input.projectId)) &&
    (!input.teamId || (Array.isArray(teamIds) && teamIds.includes(input.teamId))) &&
    (!input.parentId ||
      (typeof node.parent?.id === "string" &&
        node.parent.id.toLowerCase() === input.parentId.toLowerCase()))
  );
}

/** Refuse mismatched/malformed identities; preserve cursors even when a scope removes every row. */
export function nativeSearchPage(data: unknown, input: NativeSearchInput): NativeSearchPage {
  const root = record(data);
  const workspace = text(record(root.organization).urlKey);
  if (workspace !== input.workspace) throw new Error("LINEAR_IDENTITY_MISMATCH");
  const results = record(root.results);
  const info = record(results.pageInfo);
  if (
    !Array.isArray(results.nodes) ||
    results.nodes.length > (input.limit ?? 50) ||
    typeof info.hasNextPage !== "boolean" ||
    typeof results.totalCount !== "number" ||
    !Number.isFinite(results.totalCount) ||
    results.totalCount < 0
  )
    throw new Error("LINEAR_INVALID_RESPONSE");
  const filteredIssues =
    input.kind === "issues" && !!(input.parentId || input.teamId || input.projectId);
  let cursor = info.endCursor;
  const useCandidateCursor =
    !!input.parentId ||
    (filteredIssues && info.hasNextPage && cursor == null && results.nodes.length === 0);
  if (
    info.hasNextPage &&
    !useCandidateCursor &&
    (typeof cursor !== "string" ||
      !cursor ||
      cursor === input.cursor ||
      cursor.length > 1024 ||
      /[\r\n]/u.test(cursor))
  )
    throw new Error("LINEAR_INVALID_RESPONSE");
  const postFiltered = !!(input.parentId || input.teamId || input.projectId);
  const items: NativeSearchPage["items"] = [];
  for (const value of results.nodes) {
    const node = record(value);
    const id = input.kind === "issues" ? text(node.identifier) : text(node.id);
    const title = text(input.kind === "projects" ? node.name : node.title);
    let url: URL;
    try {
      url = new URL(text(node.url));
    } catch {
      throw new Error("LINEAR_INVALID_RESPONSE");
    }
    const kind =
      input.kind === "issues" ? "issue" : input.kind === "projects" ? "project" : "document";
    if (
      url.protocol !== "https:" ||
      url.hostname !== "linear.app" ||
      url.username ||
      url.password ||
      url.port ||
      !url.pathname.startsWith(`/${workspace}/${kind}/`)
    )
      throw new Error("LINEAR_IDENTITY_MISMATCH");
    if (input.kind === "issues" && url.pathname.split("/")[3] !== id)
      throw new Error("LINEAR_IDENTITY_MISMATCH");
    const withinScope = scoped(node, input);
    if (!withinScope && (input.kind === "issues" || !postFiltered))
      throw new Error("LINEAR_IDENTITY_MISMATCH");
    if (withinScope) items.push({ id, title, url: url.href });
  }
  if (useCandidateCursor) {
    // Parent windows need a verified candidate cursor. Other issue scopes use this only
    // for empty pages without a cursor; their matching-page order can differ from candidates.
    const candidates = record(root.candidates);
    const candidateInfo = record(candidates.pageInfo);
    if (
      !Array.isArray(candidates.nodes) ||
      candidates.nodes.length > (input.limit ?? 50) ||
      candidateInfo.hasNextPage !== info.hasNextPage ||
      candidates.totalCount !== results.totalCount
    )
      throw new Error("LINEAR_INVALID_RESPONSE");
    const ids = new Set(candidates.nodes.map((value) => text(record(value).id)));
    if (
      ids.size !== candidates.nodes.length ||
      results.nodes.some((value) => !ids.has(text(record(value).id)))
    )
      throw new Error("LINEAR_INVALID_RESPONSE");
    cursor = candidateInfo.endCursor;
    if (
      info.hasNextPage &&
      (typeof cursor !== "string" ||
        !cursor ||
        cursor === input.cursor ||
        cursor.length > 1024 ||
        /[\r\n]/u.test(cursor))
    )
      throw new Error("LINEAR_INVALID_RESPONSE");
  }
  return {
    kind: input.kind,
    term: input.term,
    workspace,
    items,
    hasMore: info.hasNextPage,
    ...(info.hasNextPage ? { cursor } : {}),
    totalCount: results.totalCount,
    postFiltered,
    ...(input.parentId ? { parentId: input.parentId.toLowerCase() } : {}),
  };
}
