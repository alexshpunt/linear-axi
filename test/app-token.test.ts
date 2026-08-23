import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LinearAppTokenProvider } from "../src/app-token.ts";

test("app token provider exchanges client credentials and reuses a mode-600 cache", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linear-axi-token-"));
  const cachePath = join(dir, "app-token.json");
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(JSON.stringify({ access_token: "token-1", expires_in: 3600 }), {
      status: 200,
    });
  };
  const options = {
    env: { LINEAR_AXI_CLIENT_ID: "client", LINEAR_AXI_CLIENT_SECRET: "secret" },
    cachePath,
    fetchImpl,
  };

  const first = await new LinearAppTokenProvider(options).getToken();
  const second = await new LinearAppTokenProvider(options).getToken();

  assert.equal(first, "token-1");
  assert.equal(second, "token-1");
  assert.equal(calls, 1);
  assert.equal((await stat(cachePath)).mode & 0o777, 0o600);
});

test("configured bearer token takes precedence over client credentials", async () => {
  let calls = 0;
  const provider = new LinearAppTokenProvider({
    env: { LINEAR_AXI_MCP_TOKEN: "configured" },
    fetchImpl: async () => {
      calls += 1;
      return new Response("", { status: 500 });
    },
  });

  assert.equal(await provider.getToken(), "configured");
  assert.equal(calls, 0);
});
