import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { run } from "../src/cli.ts";

test("comments create routes through the persona client when configured", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linear-axi-persona-command-"));
  const configPath = join(dir, "personas.json");
  await writeFile(
    configPath,
    JSON.stringify({ roles: { qa: { agentId: "qa-03", displayName: "QA · Iris" } } }),
  );
  let seen;
  const output = await run(["comments", "create", "--issue", "ALE-21", "--body", "Ready"], {
    cwd: dir,
    env: { LINEAR_AXI_PERSONA_CONFIG: configPath, PI_SUBAGENT_AGENT: "qa" },
    stdout: { write: () => true },
    mcpUrl: "https://example.test/mcp",
    client: {
      listTools: async () => [{ name: "get_issue" }],
      callTool: async () => ({ structuredContent: { id: "issue-uuid", identifier: "ALE-21" } }),
    },
    personaClient: {
      createComment: async (input) => {
        seen = input;
        return { id: "comment-1", body: input.body, user: { name: input.persona.displayName } };
      },
    },
  });

  assert.equal(seen.issueId, "issue-uuid");
  assert.equal(seen.persona.displayName, "QA · Iris");
  assert.match(seen.persona.displayIconUrl, /api\.dicebear\.com/);
  assert.match(output, /comment:/);
});
