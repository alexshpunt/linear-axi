import { LinearAppTokenProvider } from "./app-token.ts";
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

/** Native read-only object search using the configured app authorization. */
export interface NativeSearchClient {
  searchObjects(input: NativeSearchInput): Promise<NativeSearchPage>;
  listChildren?(input: NativeChildrenInput): Promise<NativeChildrenPage>;
}

export interface GraphqlCommentInput {
  issueId: string;
  body: string;
  persona: ResolvedPersona;
}

export interface PersonaCommentClient {
  createComment(input: GraphqlCommentInput): Promise<unknown>;
}

interface GraphqlResponse {
  data?: { commentCreate?: { success?: boolean; comment?: unknown } };
  errors?: Array<{ message?: string }>;
}

/** Creates Linear comments with the configured app persona fields. */
export class LinearGraphqlClient implements PersonaCommentClient {
  private readonly endpoint: string;
  private readonly tokenProvider: LinearAppTokenProvider;
  private readonly fetchImpl: typeof fetch;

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
