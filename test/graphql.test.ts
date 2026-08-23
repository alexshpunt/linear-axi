import test from "node:test";
import assert from "node:assert/strict";
import { LinearGraphqlClient } from "../src/graphql.ts";
import type { ResolvedPersona } from "../src/persona.ts";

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
