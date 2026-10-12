import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { LinearAppTokenProvider } from "./app-token.ts";
import type { InputRecord, McpTool } from "./types.ts";

/** Fixed App operations used to publish the managed Linear workflow, never arbitrary GraphQL. */
export const WORKFLOW_OPERATIONS = [
  "get_workflow_skill",
  "list_workflow_skills",
  "save_workflow_skill",
  "get_workflow_template",
  "update_workflow_template",
] as const;
export type WorkflowOperation = (typeof WORKFLOW_OPERATIONS)[number];
/** An acknowledged native effect, or a safe failure with the same create/update correlation ID. */
export interface WorkflowReceipt {
  effect: "applied" | "not-applied" | "unknown";
  data: unknown;
  error?: string;
  targetId?: string;
}
export interface WorkflowCapability extends McpTool {
  name: WorkflowOperation;
  inputSchema: Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const uuidSchema = { type: "string", pattern: UUID.source.replaceAll("a-f", "a-fA-F") };
const textSchema = { type: "string", maxLength: 1024 * 1024 };
const nodeSchema = {
  type: "object",
  required: ["type"],
  additionalProperties: false,
  properties: {
    type: { type: "string", minLength: 1, maxLength: 64 },
    text: textSchema,
    attrs: { type: "object", additionalProperties: true },
    content: { type: "array", items: { $ref: "#/$defs/node" } },
    marks: {
      type: "array",
      items: {
        type: "object",
        required: ["type"],
        additionalProperties: false,
        properties: {
          type: { type: "string", minLength: 1 },
          attrs: { type: "object", additionalProperties: true },
        },
      },
    },
  },
};
function capability(
  name: WorkflowOperation,
  properties: Record<string, unknown>,
  required: string[],
): WorkflowCapability {
  return {
    name,
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties,
      required,
      additionalProperties: false,
      ...(name === "update_workflow_template" ? { $defs: { node: nodeSchema } } : {}),
    },
    annotations: {
      readOnlyHint: name.startsWith("get_") || name.startsWith("list_"),
      destructiveHint: false,
      idempotentHint: name !== "save_workflow_skill",
    },
  };
}
const CAPABILITIES = [
  capability("get_workflow_skill", { id: uuidSchema }, ["id"]),
  capability(
    "list_workflow_skills",
    {
      teamId: uuidSchema,
      limit: { type: "integer", minimum: 1, maximum: 50, default: 50 },
      cursor: { type: "string", minLength: 1, maxLength: 4096 },
    },
    ["teamId"],
  ),
  capability(
    "save_workflow_skill",
    {
      id: uuidSchema,
      teamId: uuidSchema,
      title: { type: "string", minLength: 1, maxLength: 256, pattern: "\\S" },
      body: textSchema,
    },
    ["teamId", "title", "body"],
  ),
  capability("get_workflow_template", { id: uuidSchema }, ["id"]),
  capability(
    "update_workflow_template",
    {
      id: uuidSchema,
      descriptionData: {
        type: "object",
        required: ["type", "content"],
        additionalProperties: false,
        properties: {
          type: { const: "doc" },
          content: { type: "array", items: { $ref: "#/$defs/node" } },
        },
      },
      description: { type: "string", maxLength: 8192 },
    },
    ["id", "descriptionData"],
  ),
];
const SKILL_FIELDS =
  "id title body teamId shared inheritedFrom { id } owner { organization { id urlKey } } icon color";
const TEMPLATE_FIELDS =
  "id name type description templateData content organization { id urlKey } team { id organization { id urlKey } } inheritedFrom { id } icon color sortOrder";
const VIEWER = "viewer { organization { id urlKey } }";
const SAFE_ERRORS = new Set([
  "LINEAR_INPUT_INVALID",
  "LINEAR_RESOURCE_UNSUPPORTED",
  "LINEAR_INVALID_RESPONSE",
  "LINEAR_IDENTITY_MISMATCH",
  "LINEAR_GRAPHQL_AUTH_REQUIRED",
  "LINEAR_PERMISSION_DENIED",
  "LINEAR_RATE_LIMITED",
  "LINEAR_GRAPHQL_FAILED",
  "LINEAR_SAVED_FIELD_MISMATCH",
]);
interface Attempt {
  dispatched: boolean;
  targetId?: string;
}
function fail(code: string): never {
  throw new Error(code);
}
function object(value: unknown): value is InputRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function record(value: unknown): InputRecord {
  if (!object(value)) fail("LINEAR_INVALID_RESPONSE");
  return value;
}
function uuid(value: unknown, error = "LINEAR_INPUT_INVALID"): string {
  if (typeof value !== "string" || !UUID.test(value)) fail(error);
  return value.toLowerCase();
}
function organization(value: unknown, workspace: string, expectedId?: string): InputRecord {
  const org = record(value);
  uuid(org.id, "LINEAR_INVALID_RESPONSE");
  if (org.urlKey !== workspace || (expectedId && org.id !== expectedId))
    fail("LINEAR_IDENTITY_MISMATCH");
  return org;
}
function viewer(root: InputRecord, workspace: string, expectedId?: string): InputRecord {
  return organization(record(root.viewer).organization, workspace, expectedId);
}
function inheritance(value: unknown): void {
  if (value !== null) uuid(record(value).id, "LINEAR_INVALID_RESPONSE");
}
function document(value: unknown): boolean {
  if (
    !object(value) ||
    value.type !== "doc" ||
    !Array.isArray(value.content) ||
    Object.keys(value).some((k) => !["type", "content"].includes(k))
  )
    return false;
  let count = 0;
  const node = (v: unknown, depth: number): boolean => {
    if (
      ++count > 10000 ||
      depth > 32 ||
      !object(v) ||
      typeof v.type !== "string" ||
      !v.type.length ||
      v.type.length > 64
    )
      return false;
    if (Object.keys(v).some((k) => !["type", "text", "attrs", "content", "marks"].includes(k)))
      return false;
    if (
      (v.type === "text" && typeof v.text !== "string") ||
      (v.text !== undefined && typeof v.text !== "string")
    )
      return false;
    if (v.attrs !== undefined && !object(v.attrs)) return false;
    if (
      v.marks !== undefined &&
      (!Array.isArray(v.marks) ||
        !v.marks.every(
          (m) =>
            object(m) &&
            typeof m.type === "string" &&
            m.type.length &&
            Object.keys(m).every((k) => ["type", "attrs"].includes(k)) &&
            (m.attrs === undefined || object(m.attrs)),
        ))
    )
      return false;
    return (
      v.content === undefined ||
      (Array.isArray(v.content) && v.content.every((c) => node(c, depth + 1)))
    );
  };
  return value.content.every((v) => node(v, 0));
}
function validate(
  operation: string,
  input: unknown,
  workspace: string,
): asserts input is InputRecord {
  const schema = CAPABILITIES.find((c) => c.name === operation)?.inputSchema;
  if (!schema) fail("LINEAR_RESOURCE_UNSUPPORTED");
  if (!/^[A-Za-z0-9_-]+$/u.test(workspace) || !object(input)) fail("LINEAR_INPUT_INVALID");
  const properties = schema.properties as InputRecord;
  if (
    Object.keys(input).some((k) => !Object.hasOwn(properties, k)) ||
    (schema.required as string[]).some((k) => !Object.hasOwn(input, k))
  )
    fail("LINEAR_INPUT_INVALID");
  if (Buffer.byteLength(JSON.stringify(input), "utf8") > 2 * 1024 * 1024)
    fail("LINEAR_INPUT_INVALID");
  if (input.id !== undefined) uuid(input.id);
  if (input.teamId !== undefined) uuid(input.teamId);
  if (operation === "list_workflow_skills") {
    if (
      input.limit !== undefined &&
      (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50)
    )
      fail("LINEAR_INPUT_INVALID");
    if (
      input.cursor !== undefined &&
      (typeof input.cursor !== "string" || !input.cursor.trim() || input.cursor.length > 4096)
    )
      fail("LINEAR_INPUT_INVALID");
  }
  if (
    operation === "save_workflow_skill" &&
    (typeof input.title !== "string" ||
      !input.title.trim() ||
      input.title.length > 256 ||
      typeof input.body !== "string" ||
      input.body.length > 1024 * 1024)
  )
    fail("LINEAR_INPUT_INVALID");
  if (
    operation === "update_workflow_template" &&
    (!document(input.descriptionData) ||
      (input.description !== undefined &&
        (typeof input.description !== "string" || input.description.length > 8192)))
  )
    fail("LINEAR_INPUT_INVALID");
}

/** Fixed native workflow transport. App ownership is independent of the caller's MCP actor. */
export class NativeWorkflowClient {
  private readonly options: {
    endpoint?: string;
    tokenProvider: LinearAppTokenProvider;
    fetchImpl?: typeof fetch;
  };
  constructor(options: {
    endpoint?: string;
    tokenProvider: LinearAppTokenProvider;
    fetchImpl?: typeof fetch;
  }) {
    this.options = options;
  }
  /** Advertise only implemented local schemas; availability is not a promise of write permission. */
  capabilities(): WorkflowCapability[] {
    return structuredClone(CAPABILITIES);
  }
  /** Validate and verify scopes before saving. Every dispatched mutation is attempted exactly once. */
  async invoke(
    operation: WorkflowOperation,
    input: unknown,
    workspace: string,
    signal?: AbortSignal,
  ): Promise<WorkflowReceipt> {
    const attempt: Attempt = { dispatched: false };
    try {
      validate(operation, input, workspace);
      if (input.id) attempt.targetId = uuid(input.id);
      if (operation === "save_workflow_skill" && !input.id) attempt.targetId = randomUUID();
      let data: unknown;
      switch (operation) {
        case "get_workflow_skill":
          data = await this.skill(uuid(input.id), workspace, signal);
          break;
        case "get_workflow_template":
          data = await this.template(uuid(input.id), workspace, signal);
          break;
        case "list_workflow_skills":
          data = await this.list(input, workspace, signal);
          break;
        case "save_workflow_skill":
          data = await this.save(input, workspace, attempt, signal);
          break;
        case "update_workflow_template":
          data = await this.updateTemplate(input, workspace, attempt, signal);
          break;
      }
      return {
        effect: "applied",
        data,
        ...(attempt.targetId ? { targetId: attempt.targetId } : {}),
      };
    } catch (error) {
      return {
        effect: attempt.dispatched ? "unknown" : "not-applied",
        data: null,
        error:
          error instanceof Error && SAFE_ERRORS.has(error.message)
            ? error.message
            : "LINEAR_GRAPHQL_FAILED",
        ...(attempt.targetId ? { targetId: attempt.targetId } : {}),
      };
    }
  }
  private async request(
    query: string,
    variables: InputRecord,
    signal?: AbortSignal,
    attempt?: Attempt,
  ): Promise<InputRecord> {
    const bounded = AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])]);
    bounded.throwIfAborted();
    let token: string;
    try {
      token = await this.options.tokenProvider.getToken();
    } catch {
      fail("LINEAR_GRAPHQL_AUTH_REQUIRED");
    }
    bounded.throwIfAborted();
    if (attempt) attempt.dispatched = true;
    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(
        this.options.endpoint ?? "https://api.linear.app/graphql",
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ query, variables }),
          signal: bounded,
          redirect: "error",
        },
      );
    } catch {
      fail("LINEAR_GRAPHQL_FAILED");
    }
    if (response.status === 401) fail("LINEAR_GRAPHQL_AUTH_REQUIRED");
    if (response.status === 403) fail("LINEAR_PERMISSION_DENIED");
    if (response.status === 429) fail("LINEAR_RATE_LIMITED");
    if (!response.ok) fail("LINEAR_GRAPHQL_FAILED");
    let payload: InputRecord;
    try {
      payload = record(await response.json());
    } catch {
      fail("LINEAR_INVALID_RESPONSE");
    }
    if (payload.errors !== undefined) {
      if (!Array.isArray(payload.errors)) fail("LINEAR_INVALID_RESPONSE");
      if (payload.errors.length) {
        const codes = payload.errors.map((e) =>
          object(e) && object(e.extensions) ? e.extensions.code : undefined,
        );
        if (codes.includes("FORBIDDEN")) fail("LINEAR_PERMISSION_DENIED");
        if (codes.includes("UNAUTHENTICATED")) fail("LINEAR_GRAPHQL_AUTH_REQUIRED");
        if (codes.some((c) => c === "RATELIMITED" || c === "RATE_LIMITED"))
          fail("LINEAR_RATE_LIMITED");
        fail("LINEAR_GRAPHQL_FAILED");
      }
    }
    return record(payload.data);
  }
  private async team(
    id: string,
    workspace: string,
    signal?: AbortSignal,
    expectedOrg?: string,
  ): Promise<InputRecord> {
    const root = await this.request(
      `query WorkflowTeam($id: String!) { ${VIEWER} team(id: $id) { id organization { id urlKey } } }`,
      { id },
      signal,
    );
    const org = viewer(root, workspace, expectedOrg);
    const value = record(root.team);
    if (value.id !== id) fail("LINEAR_IDENTITY_MISMATCH");
    organization(value.organization, workspace, org.id);
    return org;
  }
  private skillRecord(
    value: unknown,
    workspace: string,
    orgId: string,
    expectedId?: string,
    expectedTeam?: string,
  ): InputRecord {
    const result = record(value);
    uuid(result.id, "LINEAR_INVALID_RESPONSE");
    if (expectedId && result.id !== expectedId) fail("LINEAR_IDENTITY_MISMATCH");
    if (
      typeof result.title !== "string" ||
      typeof result.body !== "string" ||
      typeof result.shared !== "boolean"
    )
      fail("LINEAR_INVALID_RESPONSE");
    if (result.teamId !== null) uuid(result.teamId, "LINEAR_INVALID_RESPONSE");
    if (expectedTeam && result.teamId !== expectedTeam) fail("LINEAR_IDENTITY_MISMATCH");
    inheritance(result.inheritedFrom);
    organization(record(result.owner).organization, workspace, orgId);
    return { ...result, workspace, scope: result.teamId === null ? "personal" : "team" };
  }
  private async skill(id: string, workspace: string, signal?: AbortSignal): Promise<InputRecord> {
    const root = await this.request(
      `query WorkflowSkill($id: String!) { ${VIEWER} skill: agentSkill(id: $id) { ${SKILL_FIELDS} } }`,
      { id },
      signal,
    );
    const org = viewer(root, workspace);
    const result = this.skillRecord(root.skill, workspace, org.id, id);
    if (result.teamId !== null) await this.team(result.teamId, workspace, signal, org.id);
    return result;
  }
  private async list(
    input: InputRecord,
    workspace: string,
    signal?: AbortSignal,
  ): Promise<InputRecord> {
    const teamId = uuid(input.teamId);
    const org = await this.team(teamId, workspace, signal);
    const first = input.limit ?? 50;
    const root = await this.request(
      `query WorkflowSkillList($teamId: ID!, $first: Int!, $after: String) { ${VIEWER} agentSkills(first: $first, after: $after, filter: { team: { id: { eq: $teamId } } }) { nodes { ${SKILL_FIELDS} } pageInfo { hasNextPage endCursor } } }`,
      { teamId, first, after: input.cursor ?? null },
      signal,
    );
    viewer(root, workspace, org.id);
    const connection = record(root.agentSkills);
    const page = record(connection.pageInfo);
    if (
      !Array.isArray(connection.nodes) ||
      connection.nodes.length > first ||
      typeof page.hasNextPage !== "boolean" ||
      (page.endCursor !== null && typeof page.endCursor !== "string") ||
      (page.hasNextPage && !page.endCursor?.trim())
    )
      fail("LINEAR_INVALID_RESPONSE");
    const skills = connection.nodes.map((value) =>
      this.skillRecord(value, workspace, org.id, undefined, teamId),
    );
    if (new Set(skills.map((s) => s.id)).size !== skills.length) fail("LINEAR_INVALID_RESPONSE");
    return { skills, teamId, workspace, hasNextPage: page.hasNextPage, cursor: page.endCursor };
  }
  private templateRecord(
    value: unknown,
    workspace: string,
    orgId: string,
    id: string,
  ): InputRecord {
    const result = record(value);
    if (result.id !== id) fail("LINEAR_IDENTITY_MISMATCH");
    if (
      typeof result.name !== "string" ||
      typeof result.type !== "string" ||
      typeof result.templateData !== "string" ||
      (result.description !== null && typeof result.description !== "string") ||
      (result.content !== null && typeof result.content !== "string")
    )
      fail("LINEAR_INVALID_RESPONSE");
    organization(result.organization, workspace, orgId);
    inheritance(result.inheritedFrom);
    if (result.team !== null) {
      const actualTeam = record(result.team);
      uuid(actualTeam.id, "LINEAR_INVALID_RESPONSE");
      organization(actualTeam.organization, workspace, orgId);
    }
    return {
      ...result,
      workspace,
      teamId: result.team?.id ?? null,
      scope: result.team === null ? "workspace" : "team",
    };
  }
  private async template(
    id: string,
    workspace: string,
    signal?: AbortSignal,
  ): Promise<InputRecord> {
    const root = await this.request(
      `query WorkflowTemplate($id: String!) { ${VIEWER} template(id: $id) { ${TEMPLATE_FIELDS} } }`,
      { id },
      signal,
    );
    const org = viewer(root, workspace);
    return this.templateRecord(root.template, workspace, org.id, id);
  }
  private async save(
    input: InputRecord,
    workspace: string,
    attempt: Attempt,
    signal?: AbortSignal,
  ): Promise<InputRecord> {
    const teamId = uuid(input.teamId);
    const id = attempt.targetId!;
    const org = await this.team(teamId, workspace, signal);
    let existing: InputRecord | undefined;
    if (input.id) {
      existing = await this.skill(id, workspace, signal);
      organization(record(existing.owner).organization, workspace, org.id);
      if (existing.teamId !== teamId || existing.inheritedFrom !== null)
        fail("LINEAR_IDENTITY_MISMATCH");
    }
    const variables = existing
      ? { id, input: { title: input.title, body: input.body } }
      : { input: { id, teamId, title: input.title, body: input.body } };
    const mutation = existing
      ? `mutation WorkflowSkillUpdate($id: String!, $input: AgentSkillUpdateInput!) { saved: agentSkillUpdate(id: $id, input: $input) { success agentSkill { ${SKILL_FIELDS} } } }`
      : `mutation WorkflowSkillCreate($input: AgentSkillCreateInput!) { saved: agentSkillCreate(input: $input) { success agentSkill { ${SKILL_FIELDS} } } }`;
    const root = await this.request(mutation, variables, signal, attempt);
    const saved = record(root.saved);
    if (saved.success !== true) fail("LINEAR_INVALID_RESPONSE");
    const result = this.skillRecord(saved.agentSkill, workspace, org.id, id, teamId);
    if (
      result.title !== input.title ||
      result.body !== input.body ||
      result.inheritedFrom !== null ||
      (existing &&
        ["icon", "color", "shared", "owner"].some(
          (k) => !isDeepStrictEqual(result[k], existing[k]),
        ))
    )
      fail("LINEAR_SAVED_FIELD_MISMATCH");
    return result;
  }
  private async updateTemplate(
    input: InputRecord,
    workspace: string,
    attempt: Attempt,
    signal?: AbortSignal,
  ): Promise<InputRecord> {
    const id = uuid(input.id);
    const existing = await this.template(id, workspace, signal);
    if (!["issue", "document"].includes(existing.type) || existing.inheritedFrom !== null)
      fail("LINEAR_RESOURCE_UNSUPPORTED");
    let prior: InputRecord;
    try {
      prior = record(JSON.parse(existing.templateData));
    } catch {
      fail("LINEAR_INVALID_RESPONSE");
    }
    const merged = { ...prior, descriptionData: input.descriptionData };
    const update = {
      templateData: JSON.stringify(merged),
      ...(Object.hasOwn(input, "description") ? { description: input.description } : {}),
    };
    const root = await this.request(
      `mutation WorkflowTemplateUpdate($id: String!, $input: TemplateUpdateInput!) { saved: templateUpdate(id: $id, input: $input) { success template { ${TEMPLATE_FIELDS} } } }`,
      { id, input: update },
      signal,
      attempt,
    );
    const saved = record(root.saved);
    if (saved.success !== true) fail("LINEAR_INVALID_RESPONSE");
    const result = this.templateRecord(saved.template, workspace, existing.organization.id, id);
    let actual: InputRecord;
    try {
      actual = record(JSON.parse(result.templateData));
    } catch {
      fail("LINEAR_INVALID_RESPONSE");
    }
    if (
      !isDeepStrictEqual(actual, merged) ||
      result.description !==
        (Object.hasOwn(input, "description") ? input.description : existing.description) ||
      ["type", "name", "team", "inheritedFrom", "icon", "color", "sortOrder"].some(
        (k) => !isDeepStrictEqual(result[k], existing[k]),
      )
    )
      fail("LINEAR_SAVED_FIELD_MISMATCH");
    return result;
  }
}
