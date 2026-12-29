// A small Linear that keeps what the CLI saves. The CLI runs as a real process against it.
import type { TestContext } from "node:test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { NamedConnections } from "#axi/named-connections.ts";
import { CLI_PATH as cli } from "./cli-path.ts";
import { fixtureRecord } from "./json.ts";
import { applyV4a } from "./v4a.ts";

type Row = Record<string, unknown>;
type Kind = "issue" | "project" | "document" | "comment" | "issueLabel";

const network = new URL("./app-renewal-network.mjs", import.meta.url).href;
const KEY = "synthetic-workspace-key";
const SLUG = "acme";
const organization = { id: "55555555-5555-4555-8555-555555555555", name: "Acme", urlKey: SLUG };
const viewer = { id: "user-1", name: "Fixture", email: "fixture@example.com" };
const team = { id: "77777777-7777-4777-8777-777777777777", name: "Engineering", key: "ENG" };
const todo = { id: "state-todo", name: "Todo", type: "unstarted" };
const done = { id: "state-done", name: "Done", type: "completed" };
const none = { nodes: [], pageInfo: { hasNextPage: false } };
const connection = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false } });

export const ISSUE_ID = "11111111-1111-4111-8111-111111111111";
export const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
export const DOCUMENT_ID = "33333333-3333-4333-8333-333333333333";
export const COMMENT_ID = "44444444-4444-4444-8444-444444444444";
export const LABEL_GROUP_ID = "66666666-6666-4666-8666-666666666666";
export const TEXT = "## Goal\n\nShip the first version.\n\n## Notes\n\nNothing yet.";

export interface CliResult {
  code: number | null;
  output: string;
}

export async function linearWorkspace(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "linear-workspace-")));
  const store: Record<Kind, Map<string, Row>> = {
    issue: new Map(),
    project: new Map(),
    document: new Map(),
    comment: new Map(),
    issueLabel: new Map(),
  };
  const files: Array<{ url: string; bytes: Buffer; authorization?: string }> = [];
  const operations: string[] = [];
  const relations: Row[] = [];
  const on: {
    /** Runs before the answer to the named operation, as a second user would act. */
    before: Map<string, () => void>;
    /** Answers every request with a rate limit. */
    limited: boolean;
  } = { before: new Map(), limited: false };

  /** Save fields of a mutation input the way Linear shows them afterwards. */
  const save = (kind: Kind, id: string, input: Row): Row => {
    const {
      teamId: _team,
      teamIds: _teams,
      stateId,
      projectId,
      issueId,
      parentId,
      ...fields
    } = input;
    const known = store[kind].get(id);
    const number = store[kind].size + 1;
    const base: Record<Kind, Row> = {
      issue: {
        identifier: `ENG-${number}`,
        url: `https://linear.app/${SLUG}/issue/ENG-${number}/fixture`,
        team,
        state: todo,
        labels: none,
        attachments: none,
      },
      project: {
        slugId: `p${number}`,
        url: `https://linear.app/${SLUG}/project/fixture-p${number}`,
        teams: connection([team]),
        labels: none,
        initiatives: none,
        initiativeToProjects: none,
        members: none,
        needs: none,
        projectMilestones: none,
        documents: none,
        externalLinks: none,
        attachments: none,
        status: { id: "status-1", name: "Backlog", type: "backlog" },
      },
      document: {
        slugId: `d${number}`,
        url: `https://linear.app/${SLUG}/document/fixture-d${number}`,
        creator: viewer,
        sharedWith: [],
      },
      comment: { user: viewer },
      issueLabel: { team: _team ? team : null, isGroup: false },
    };
    const saved = {
      ...(known ?? { id, createdAt: "2026-01-01T00:00:00.000Z", ...base[kind] }),
      ...fields,
      updatedAt: "2026-01-02T00:00:00.000Z",
      ...(stateId ? { state: stateId === done.id ? done : todo } : {}),
      ...(projectId ? { project: store.project.get(String(projectId)) } : {}),
      ...(issueId ? { issue: store.issue.get(String(issueId)) } : {}),
      ...(kind === "issueLabel" && parentId
        ? { parent: store.issueLabel.get(String(parentId)) }
        : {}),
    };
    store[kind].set(id, saved);
    return saved;
  };
  save("project", PROJECT_ID, { name: "Roadmap", description: "Short summary", content: TEXT });
  save("issue", ISSUE_ID, { title: "Fix login", description: TEXT, projectId: PROJECT_ID });
  save("document", DOCUMENT_ID, { title: "Spec", content: TEXT, projectId: PROJECT_ID });
  save("comment", COMMENT_ID, { body: "First comment", issueId: ISSUE_ID });
  save("issueLabel", LABEL_GROUP_ID, { name: "Area", isGroup: true, teamId: team.id });

  const find = (kind: Kind, id: unknown): Row | undefined =>
    [...store[kind].values()].find((item) => [item.id, item.identifier, item.slugId].includes(id));
  const all = (kind: Kind) => connection([...store[kind].values()]);

  /** An issue as Linear answers it: with its relations only when the query asks for them. */
  const issueAnswer = (id: unknown, query: string): Row | undefined => {
    const issue = find("issue", id);
    if (!issue || !query.includes("inverseRelations")) return issue;
    const side = (own: string, other: string, name: string) =>
      connection(
        relations
          .filter((relation) => relation[own] === issue.id)
          .map(({ id: relationId, type, [other]: otherId }) => ({
            id: relationId,
            type,
            [name]: find("issue", otherId),
          })),
      );
    return {
      ...issue,
      relations: side("issueId", "relatedIssueId", "relatedIssue"),
      inverseRelations: side("relatedIssueId", "issueId", "issue"),
    };
  };

  /** The rows that a filter names by id, key or name. */
  const named = (rows: Row[], filter: unknown) => {
    const wanted = JSON.stringify(filter).toLowerCase();
    return connection(
      rows.filter((item) =>
        [item.id, item.key, item.name].some(
          (name) => typeof name === "string" && wanted.includes(`"${name.toLowerCase()}"`),
        ),
      ),
    );
  };

  /** The labels that the conditions of a list filter let through. */
  const labels = (filter: unknown) => {
    const conditions = fixtureRecord(filter).and as Row[];
    const name = conditions.find((condition) => condition.name)?.name;
    const groups = !conditions.some((condition) => condition.isGroup);
    const shown = [...store.issueLabel.values()].filter((label) => groups || !label.isGroup);
    return name ? named(shown, name) : connection(shown);
  };

  function references(query: string, variables: Row): Row {
    const known: Record<string, Row[] | undefined> = {
      teams: [team],
      users: [viewer],
      workflowStates: [todo, done],
      projects: [...store.project.values()],
      issueLabels: [...store.issueLabel.values()],
    };
    const found: Row = {};
    for (const [, alias = "", collection = ""] of query.matchAll(/(r\d+): (\w+)\(/gu)) {
      const filter = variables[alias.replace("r", "f")];
      if (collection === "issues") {
        const { eq } = fixtureRecord(fixtureRecord(filter).number);
        const issue = find("issue", `ENG-${String(eq)}`);
        found[alias] = connection(issue ? [issue] : []);
      } else found[alias] = named(known[collection] ?? [], filter);
    }
    return found;
  }

  function answer(name: string, query: string, variables: Row): Row | undefined {
    const { id } = variables;
    const mutation = /\{ (\w+)\(/u.exec(query)?.[1] ?? "";
    const [, kind = "", action] = /^(\w+)(Create|Update)$/u.exec(mutation) ?? [];
    switch (name) {
      case "ConnectionIdentity":
        return { viewer: { ...viewer, organization } };
      case "LinearWorkspace":
        return { organization };
      case "StorageScope":
        return { organization, issue: find("issue", variables.issue) };
      case "LinearIssues":
        return { issues: all("issue"), searchIssues: all("issue") };
      case "LinearIssue":
      case "LinearCurrent":
      case "LinearSaved":
      case "LinearCommented":
      case "LinearIssueId":
        return { issue: issueAnswer(id, query) };
      case "LinearComments":
        return { issue: { ...find("issue", id), comments: all("comment") } };
      case "LinearLabels":
        return { issueLabels: labels(variables.filter) };
      case "LinearProjects":
        return { projects: all("project") };
      case "LinearProject":
      case "LinearProjectCurrent":
        return { projects: named([...store.project.values()], variables.filter) };
      case "LinearProjectSaved":
        return { project: find("project", id) };
      case "LinearDirectory":
        return { documents: all("document") };
      case "LinearDocument":
        return { document: find("document", id), documents: none };
      case "LinearDocumentContent":
        return { document: find("document", id) };
      case "LinearReferences":
        return references(query, variables);
      case "LinearTeam":
        return { teams: named([team], variables.filter) };
      case "LinearFindTeam":
        return { teams: connection([team]) };
      case "LinearCreate":
      case "LinearChange": {
        if (mutation === "issueRelationDelete") {
          const at = relations.findIndex((relation) => relation.id === id);
          relations.splice(at, 1);
          return { [mutation]: { success: true } };
        }
        const input = fixtureRecord(variables.input);
        if (mutation === "issueRelationCreate") {
          relations.push(input);
          return { [mutation]: { success: true, issueRelation: { id: input.id } } };
        }
        if (!action || !(kind in store)) return undefined;
        const saved = save(kind as Kind, String(action === "Create" ? input.id : id), input);
        return { [mutation]: { success: true, [kind]: saved } };
      }
      case "Upload": {
        const url = `https://uploads.linear.app/fixture/${String(variables.filename)}`;
        return {
          fileUpload: {
            success: true,
            uploadFile: { uploadUrl: url, assetUrl: url, headers: [] },
          },
        };
      }
      case "Attach": {
        const { url } = fixtureRecord(variables.input);
        return { attachmentCreate: { success: true, attachment: { id: "attachment-1", url } } };
      }
      case "FixtureReaction":
        return { reactionCreate: { success: true, input: variables.input } };
      default:
        return query.includes("viewer") ? { viewer: { ...viewer, organization } } : undefined;
    }
  }

  /** Linear still offers this old operation, and it takes a team only by its id. */
  function createLabel({ teamId, parent, ...fields }: Row) {
    const refused = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
    if (teamId !== undefined && teamId !== team.id) return refused("teamId must be a UUID.");
    const group = [...store.issueLabel.values()].find((label) => label.id === parent);
    if (parent !== undefined && !group?.isGroup) return refused("Parent label group not found");
    const { id, name } = save("issueLabel", randomUUID(), { ...fields, teamId, parentId: parent });
    return { content: [{ type: "text", text: JSON.stringify({ id, name }) }] };
  }

  async function mcp(request: IncomingMessage, response: ServerResponse, body: unknown) {
    const protocol = new Server(
      { name: "linear-fixture", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    protocol.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [{ name: "UpdateIssue", inputSchema: { type: "object" as const } }],
    }));
    protocol.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      operations.push(params.name);
      if (params.name === "create_issue_label") return createLabel(fixtureRecord(params.arguments));
      if (params.name !== "UpdateIssue") {
        const text = `MCP error -32602: Tool ${params.name} not found`;
        throw Object.assign(new Error(text), { code: -32602 });
      }
      on.before.get(params.name)?.();
      const input = fixtureRecord(params.arguments);
      const id = String(fixtureRecord(input.issue).id);
      const [edit] = input.description as Row[];
      try {
        const current = String(store.issue.get(id)?.description);
        save("issue", id, { description: applyV4a(current, String(edit?.value)) });
        return { content: [{ type: "text", text: "{}" }] };
      } catch {
        const text = "Content operation 1 (patch) could not be applied";
        return { isError: true, content: [{ type: "text", text }] };
      }
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    response.once("close", () => void protocol.close());
    await protocol.connect(transport);
    await transport.handleRequest(request, response, body);
  }

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
    const bytes = Buffer.concat(chunks);
    const { authorization } = request.headers;
    if (request.method === "PUT") {
      files.push({ url: String(request.url), bytes, authorization });
      response.end();
      return;
    }
    const send = (status: number, value: unknown, headers = {}) =>
      response
        .writeHead(status, { "content-type": "application/json", ...headers })
        .end(JSON.stringify(value));
    if (authorization?.replace(/^Bearer /u, "") !== KEY) {
      send(401, {});
      return;
    }
    const body: unknown = bytes.length ? JSON.parse(bytes.toString("utf8")) : undefined;
    if (request.url === "/mcp") {
      await mcp(request, response, body);
      return;
    }
    const { query, variables } = fixtureRecord(body);
    const name = /^\s*\w+ (\w+)/u.exec(String(query))?.[1] ?? "";
    operations.push(name);
    on.before.get(name)?.();
    if (on.limited) {
      const errors = [{ message: "Rate limited", extensions: { code: "RATELIMITED" } }];
      send(400, { errors }, { "retry-after": "60" });
      return;
    }
    const data = answer(name, String(query), fixtureRecord(variables ?? {}));
    // Linear adds a temporary signature to each file link of a text that is read with this header.
    const signed = request.headers["public-file-urls-expire-in"] !== undefined;
    const shown = JSON.stringify({ data }).replaceAll(
      /https:\/\/uploads\.linear\.app\/[\w/.-]+/gu,
      (link) => (signed && name !== "Upload" ? `${link}?signature=temporary` : link),
    );
    if (data) send(200, JSON.parse(shown));
    else send(400, { errors: [{ message: `The fixture has no answer for ${name}` }] });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const directory = join(root, "work");
  await mkdir(directory);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    // The default place, so that a run without this variable finds the same account.
    PI_CODING_AGENT_DIR: join(root, ".pi", "agent"),
    CODEX_CONFIG: join(root, "absent.toml"),
    LINEAR_TEST_HTTP_ORIGIN: origin,
    LINEAR_AXI_GRAPHQL_URL: `${origin}/graphql`,
    LINEAR_AXI_MCP_URL: `${origin}/mcp`,
  };
  const accounts = new NamedConnections({ env });
  const account = await accounts.importCredential({ type: "api-key", token: KEY, name: "Work" });
  await accounts.setDefault(account.connectionId ?? null);

  /** Run the CLI, or an installed command, without a terminal, as an agent does. */
  const run = (
    args: string[],
    command = [process.execPath, "--import", network, cli],
    environment = env,
  ) =>
    new Promise<CliResult>((resolve, reject) => {
      const [file = "", ...before] = command;
      const child = spawn(file, [...before, ...args], {
        cwd: directory,
        env: environment,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.once("error", reject);
      child.once("close", (code) => resolve({ code, output }));
    });
  return { directory, env, files, find, on, operations, relations, root, run, save, store };
}
