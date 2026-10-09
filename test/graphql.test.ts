import test from "node:test";
import assert from "node:assert/strict";
import { LinearGraphqlClient } from "../src/graphql.ts";
import type { ResolvedPersona } from "../src/persona.ts";

function searchClient(data, requests: any[] = []) {
  return new LinearGraphqlClient({
    tokenProvider: { getToken: async () => "fixture", clearCache: async () => {} } as any,
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify({ data }), { status: 200 });
    },
  });
}

test("native project search uses GraphQL full-text search and returns canonical page identities", async () => {
  const requests: any[] = [];
  const client = searchClient(
    {
      organization: { urlKey: "example" },
      results: {
        nodes: [
          {
            id: "project-uuid",
            name: "Project",
            url: "https://linear.app/example/project/project-6f51449a9179",
            teams: { nodes: [{ id: "team-id" }] },
          },
        ],
        pageInfo: { hasNextPage: true, endCursor: "next" },
        totalCount: 3,
      },
    },
    requests,
  );
  const result = await client.searchObjects({
    kind: "projects",
    term: "body-only phrase",
    workspace: "example",
    limit: 10,
    cursor: "previous",
    includeComments: true,
  });
  assert.equal(result.hasMore, true);
  assert.equal(result.cursor, "next");
  assert.equal(result.workspace, "example");
  assert.deepEqual(result.items, [
    {
      id: "project-uuid",
      title: "Project",
      url: "https://linear.app/example/project/project-6f51449a9179",
    },
  ]);
  assert.match(requests[0].query, /results: searchProjects\(/);
  assert.deepEqual(requests[0].variables, {
    term: "body-only phrase",
    first: 10,
    after: "previous",
    includeComments: true,
    includeArchived: false,
  });
});

test("native issue search uses hard filters, not the deprecated team ranking boost", async () => {
  const requests: any[] = [];
  const client = searchClient(
    {
      organization: { urlKey: "example" },
      results: {
        nodes: [
          {
            id: "issue-uuid",
            identifier: "ENG-12",
            title: "Issue",
            url: "https://linear.app/example/issue/ENG-12/issue",
            team: { id: "team-id" },
            project: { id: "project-id" },
          },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
        totalCount: 1,
      },
    },
    requests,
  );
  const result = await client.searchObjects({
    kind: "issues",
    term: "word",
    workspace: "example",
    teamId: "team-id",
    projectId: "project-id",
  });
  assert.equal(result.items[0].id, "ENG-12");
  assert.deepEqual(requests[0].variables.filter, {
    team: { id: { eq: "team-id" } },
    project: { id: { eq: "project-id" } },
  });
  assert.equal(requests[0].variables.teamId, undefined);
});

test("document scope removes outside records but keeps server continuation and incomplete coverage", async () => {
  const client = searchClient({
    organization: { urlKey: "example" },
    results: {
      nodes: [
        {
          id: "doc-outside",
          title: "Outside",
          url: "https://linear.app/example/document/outside-111111111111",
          project: { id: "outside" },
        },
      ],
      pageInfo: { hasNextPage: true, endCursor: "next" },
      totalCount: 4,
    },
  });
  const result = await client.searchObjects({
    kind: "documents",
    term: "word",
    workspace: "example",
    projectId: "inside",
  });
  assert.deepEqual(result.items, []);
  assert.equal(result.hasMore, true);
  assert.equal(result.cursor, "next");
  assert.equal(result.postFiltered, true);
});

test("native search refuses workspace mismatch, malformed pages and missing continuation", async () => {
  const valid = {
    organization: { urlKey: "example" },
    results: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null }, totalCount: 0 },
  };
  await assert.rejects(
    () => searchClient(valid).searchObjects({ kind: "issues", term: "word", workspace: "other" }),
    /LINEAR_IDENTITY_MISMATCH/,
  );
  for (const results of [
    { nodes: [], pageInfo: { hasNextPage: true, endCursor: null }, totalCount: 1 },
    { nodes: [{}], pageInfo: { hasNextPage: false }, totalCount: 1 },
  ]) {
    await assert.rejects(
      () =>
        searchClient({ ...valid, results }).searchObjects({
          kind: "issues",
          term: "word",
          workspace: "example",
        }),
      /LINEAR_INVALID_RESPONSE/,
    );
  }
});

test("native search refreshes once and sanitizes rate, permission and GraphQL failures", async () => {
  const input = { kind: "issues" as const, term: "word", workspace: "example" };
  let calls = 0;
  let cleared = 0;
  const client = new LinearGraphqlClient({
    tokenProvider: {
      getToken: async () => "fixture",
      clearCache: async () => {
        cleared++;
      },
    } as any,
    fetchImpl: async () => {
      calls++;
      return new Response("private body", { status: 401 });
    },
  });
  await assert.rejects(() => client.searchObjects(input), /^Error: LINEAR_GRAPHQL_AUTH_REQUIRED$/);
  assert.equal(calls, 2);
  assert.equal(cleared, 1);
  for (const [status, code] of [
    [429, "LINEAR_RATE_LIMITED"],
    [403, "LINEAR_PERMISSION_DENIED"],
    [500, "LINEAR_GRAPHQL_FAILED"],
  ] as const) {
    const failed = new LinearGraphqlClient({
      tokenProvider: { getToken: async () => "fixture" } as any,
      fetchImpl: async () => new Response("private body", { status }),
    });
    await assert.rejects(() => failed.searchObjects(input), new RegExp(`^Error: ${code}$`));
  }
  const failed = new LinearGraphqlClient({
    tokenProvider: { getToken: async () => "fixture" } as any,
    fetchImpl: async () =>
      new Response(JSON.stringify({ errors: [{ message: "private content" }] })),
  });
  await assert.rejects(() => failed.searchObjects(input), /^Error: LINEAR_GRAPHQL_FAILED$/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => client.searchObjects({ ...input, signal: controller.signal }), {
    name: "AbortError",
  });
});

const persona: ResolvedPersona = {
  role: "qa",
  agentId: "qa-03",
  displayName: "QA · Iris",
  seed: "qa:qa-03:QA · Iris",
  style: "bottts-neutral",
  displayIconUrl: "https://api.dicebear.com/avatar.png",
};

test("GraphQL persona comment mutation sends createAsUser and avatar", async () => {
  let request;
  const client = new LinearGraphqlClient({
    endpoint: "https://linear.example/graphql",
    tokenProvider: { getToken: async () => "configured", clearCache: async () => {} } as any,
    fetchImpl: async (_url, init) => {
      request = JSON.parse(init.body as string);
      return new Response(
        JSON.stringify({
          data: { commentCreate: { success: true, comment: { id: "c1", body: "Ready" } } },
        }),
        { status: 200 },
      );
    },
  });

  const comment = await client.createComment({ issueId: "issue-1", body: "Ready", persona });

  assert.deepEqual(comment, { id: "c1", body: "Ready" });
  assert.deepEqual(request.variables.input, {
    issueId: "issue-1",
    body: "Ready",
    createAsUser: "QA · Iris",
    displayIconUrl: "https://api.dicebear.com/avatar.png",
  });
});

test("GraphQL persona client refreshes once after unauthorized response", async () => {
  let calls = 0;
  let refreshes = 0;
  const client = new LinearGraphqlClient({
    tokenProvider: {
      getToken: async (refresh: boolean) => {
        if (refresh) refreshes += 1;
        return refresh ? "fresh" : "stale";
      },
      clearCache: async () => {},
    } as any,
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? new Response("", { status: 401 })
        : new Response(
            JSON.stringify({ data: { commentCreate: { success: true, comment: { id: "c2" } } } }),
            { status: 200 },
          );
    },
  });

  assert.deepEqual(await client.createComment({ issueId: "issue-1", body: "Ready", persona }), {
    id: "c2",
  });
  assert.equal(calls, 2);
  assert.equal(refreshes, 1);
});
