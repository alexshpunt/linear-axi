import { LinearAppTokenProvider } from "./app-token.ts";
import type { ResolvedPersona } from "./persona.ts";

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
