import { LinearAppTokenProvider } from "./app-token.ts";
import {
  NativeWorkflowClient,
  type WorkflowCapability,
  type WorkflowOperation,
  type WorkflowReceipt,
} from "./native-workflow.ts";
import {
  nativeChildrenPage,
  nativeChildrenQuery,
  type NativeChildrenInput,
  type NativeChildrenPage,
} from "./lib/native-children.ts";
import type { ResolvedPersona } from "./persona.ts";
import {
  nativeSearchPage,
  nativeSearchQuery,
  type NativeSearchInput,
  type NativeSearchPage,
} from "./lib/native-search.ts";

/** MCP issue identity to correlate with the independently authorized native App read. */
export interface NativeIssueEstimateInput {
  workspace: string;
  issueId: string;
  identifier: string;
  signal?: AbortSignal;
}
/** Verified native issue identity and its actual estimate; null means explicitly unset. */
export interface NativeIssueEstimate {
  id: string;
  identifier: string;
  estimate: number | null;
}
/** Native App search and optional fixed resource helpers using existing authorization. */
export interface NativeSearchClient {
  searchObjects(input: NativeSearchInput): Promise<NativeSearchPage>;
  listChildren?(input: NativeChildrenInput): Promise<NativeChildrenPage>;
  /** App actor may differ from MCP; implementations must verify workspace and issue correlation. */
  readIssueEstimate?(input: NativeIssueEstimateInput): Promise<NativeIssueEstimate>;
  /** Local fixed schemas; available only with an independently authorized native workflow client. */
  workflowCapabilities?(): WorkflowCapability[];
  /** Verify native ownership and attempt each fixed mutation once; retain unknown target identity. */
  invokeWorkflow?(
    operation: WorkflowOperation,
    input: unknown,
    workspace: string,
    signal?: AbortSignal,
  ): Promise<WorkflowReceipt>;
}

export interface GraphqlCommentInput {
  issueId: string;
  body: string;
  persona: ResolvedPersona;
}

export interface PersonaCommentClient {
  createComment(input: GraphqlCommentInput): Promise<unknown>;
}

function estimateRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("LINEAR_INVALID_RESPONSE");
  return value as Record<string, unknown>;
}
interface GraphqlResponse {
  data?: { commentCreate?: { success?: boolean; comment?: unknown } };
  errors?: Array<{ message?: string }>;
}

/** Existing App authorization for persona comments, native reads and fixed workflow saves. */
export class LinearGraphqlClient implements PersonaCommentClient {
  private readonly endpoint: string;
  private readonly tokenProvider: LinearAppTokenProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly workflow: NativeWorkflowClient;

  constructor({
    endpoint = "https://api.linear.app/graphql",
    tokenProvider,
    fetchImpl = fetch,
  }: {
    endpoint?: string;
    tokenProvider: LinearAppTokenProvider;
    fetchImpl?: typeof fetch;
  }) {
    this.endpoint = endpoint;
    this.tokenProvider = tokenProvider;
    this.fetchImpl = fetchImpl;
    this.workflow = new NativeWorkflowClient({ endpoint, tokenProvider, fetchImpl });
  }

  /** Publish the local fixed workflow schemas, not untrusted server-defined write operations. */
  workflowCapabilities(): WorkflowCapability[] {
    return this.workflow.capabilities();
  }

  /** Use existing App authorization for a verified workflow read or a single save attempt. */
  invokeWorkflow(
    operation: WorkflowOperation,
    input: unknown,
    workspace: string,
    signal?: AbortSignal,
  ): Promise<WorkflowReceipt> {
    return this.workflow.invoke(operation, input, workspace, signal);
  }
  /** Return bounded native identities; never expose response bodies or bearer tokens in errors. */
  async searchObjects(input: NativeSearchInput): Promise<NativeSearchPage> {
    return nativeSearchPage(await this.readQuery(nativeSearchQuery(input), input.signal), input);
  }

  /** Read direct children with the same existing native API authorization. */
  async listChildren(input: NativeChildrenInput): Promise<NativeChildrenPage> {
    return nativeChildrenPage(
      await this.readQuery(nativeChildrenQuery(input), input.signal),
      input,
    );
  }

  /**
   * Fill MCP's omitted estimate using existing App authorization, never inferred defaults.
   * The App actor can differ from MCP: verify both workspace ownership and issue identity.
   * Uses a fixed read-only query; failures expose only sanitized codes.
   */
  async readIssueEstimate(input: NativeIssueEstimateInput): Promise<NativeIssueEstimate> {
    if (
      !/^[A-Za-z0-9_-]+$/u.test(input.workspace) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(input.issueId) ||
      !/^[A-Za-z0-9_]+-[0-9]+$/u.test(input.identifier)
    )
      throw new Error("LINEAR_INPUT_INVALID");
    try {
      const signal = AbortSignal.any([
        AbortSignal.timeout(30_000),
        ...(input.signal ? [input.signal] : []),
      ]);
      const root = estimateRecord(
        await this.readQuery(
          {
            query: `query IssueEstimate($id: String!) {
          viewer { organization { urlKey } }
          issue(id: $id) {
            id identifier estimate
            team { organization { urlKey } }
          }
        }`,
            variables: { id: input.issueId.toLowerCase() },
          },
          signal,
        ),
      );
      const viewerWorkspace = estimateRecord(estimateRecord(root.viewer).organization).urlKey;
      const issue = estimateRecord(root.issue);
      const issueWorkspace = estimateRecord(estimateRecord(issue.team).organization).urlKey;
      if (
        viewerWorkspace !== input.workspace ||
        issueWorkspace !== input.workspace ||
        issue.id !== input.issueId.toLowerCase() ||
        issue.identifier !== input.identifier
      )
        throw new Error("LINEAR_IDENTITY_MISMATCH");
      if (
        issue.estimate !== null &&
        (typeof issue.estimate !== "number" || !Number.isFinite(issue.estimate))
      )
        throw new Error("LINEAR_INVALID_RESPONSE");
      return {
        id: issue.id as string,
        identifier: issue.identifier as string,
        estimate: issue.estimate as number | null,
      };
    } catch (error) {
      if (
        error instanceof Error &&
        [
          "LINEAR_GRAPHQL_AUTH_REQUIRED",
          "LINEAR_PERMISSION_DENIED",
          "LINEAR_RATE_LIMITED",
          "LINEAR_GRAPHQL_FAILED",
          "LINEAR_INVALID_RESPONSE",
          "LINEAR_IDENTITY_MISMATCH",
        ].includes(error.message)
      )
        throw error;
      throw new Error("LINEAR_GRAPHQL_FAILED");
    }
  }
  private async readQuery(
    request: { query: string; variables: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted();
      let token: string;
      try {
        token = await this.tokenProvider.getToken(attempt === 1);
      } catch {
        signal?.throwIfAborted();
        throw new Error("LINEAR_GRAPHQL_AUTH_REQUIRED");
      }
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(request),
        signal,
      });
      if (response.status === 401 && attempt === 0) {
        await this.tokenProvider.clearCache();
        continue;
      }
      if (response.status === 401) throw new Error("LINEAR_GRAPHQL_AUTH_REQUIRED");
      if (response.status === 403) throw new Error("LINEAR_PERMISSION_DENIED");
      if (response.status === 429) throw new Error("LINEAR_RATE_LIMITED");
      if (!response.ok) throw new Error("LINEAR_GRAPHQL_FAILED");
      let payload: { data?: unknown; errors?: Array<{ extensions?: { code?: string } }> };
      try {
        payload = await response.json();
      } catch {
        throw new Error("LINEAR_INVALID_RESPONSE");
      }
      if (payload.errors?.length) {
        const codes = payload.errors.map((error) => error.extensions?.code);
        if (codes.includes("RATELIMITED") || codes.includes("RATE_LIMITED"))
          throw new Error("LINEAR_RATE_LIMITED");
        if (codes.includes("FORBIDDEN")) throw new Error("LINEAR_PERMISSION_DENIED");
        if (codes.includes("UNAUTHENTICATED")) throw new Error("LINEAR_GRAPHQL_AUTH_REQUIRED");
        throw new Error("LINEAR_GRAPHQL_FAILED");
      }
      return payload.data;
    }
    throw new Error("LINEAR_GRAPHQL_AUTH_REQUIRED");
  }

  async createComment(input: GraphqlCommentInput): Promise<unknown> {
    return this.request(input, false);
  }

  private async request(input: GraphqlCommentInput, retried: boolean): Promise<unknown> {
    const token = await this.tokenProvider.getToken(retried);
    const response = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query: `mutation CommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) {
    success
    comment {
      id
      body
      createdAt
      updatedAt
      url
      user { name }
    }
  }
}`,
        variables: {
          input: {
            issueId: input.issueId,
            body: input.body,
            createAsUser: input.persona.displayName,
            displayIconUrl: input.persona.displayIconUrl,
          },
        },
      }),
    });

    if (response.status === 401 && !retried) {
      await this.tokenProvider.clearCache();
      return this.request(input, true);
    }
    if (!response.ok) throw new Error(`Linear GraphQL request failed (${response.status})`);

    const payload = (await response.json()) as GraphqlResponse;
    const error = payload.errors?.find((entry) => entry.message)?.message;
    if (error) throw new Error(error);
    const result = payload.data?.commentCreate;
    if (!result?.success || !result.comment) throw new Error("Linear comment creation failed");
    return result.comment;
  }
}
