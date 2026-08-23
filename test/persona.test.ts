import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { personaSeed, resolvePersona } from "../src/persona.ts";

test("persona seed stays stable for one Pi session", () => {
  assert.equal(personaSeed("session-123"), "pi-session:session-123");
});

test("persona resolution uses the subagent name and Pi session ID", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linear-axi-persona-"));
  const path = join(dir, "personas.json");
  await writeFile(
    path,
    JSON.stringify({
      roles: {
        developer: {
          agentId: "dev-03",
          displayName: "Developer · Atlas",
          style: "bottts",
          backgroundColor: "77dd77",
          teamColors: { ide: "6ca6ff" },
        },
      },
    }),
  );

  const persona = await resolvePersona(
    {
      LINEAR_AXI_PERSONA_CONFIG: path,
      PI_SUBAGENT_AGENT: "developer",
      PI_SESSION_ID: "session-123",
      LINEAR_AXI_TEAM: "ide",
    },
    dir,
  );

  assert.equal(persona?.seed, "pi-session:session-123");
  assert.equal(persona?.displayName, "Developer");
  assert.match(persona?.displayIconUrl ?? "", /api\.dicebear\.com\/9\.x\/bottts\/png/);
  assert.match(persona?.displayIconUrl ?? "", /backgroundColor=6ca6ff/);
});

test("persona resolution works without a project registry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linear-axi-persona-"));
  const persona = await resolvePersona(
    { PI_SUBAGENT_AGENT: "scout", PI_SESSION_ID: "session-456" },
    dir,
  );

  assert.equal(persona?.role, "scout");
  assert.equal(persona?.displayName, "Scout");
  assert.equal(persona?.seed, "pi-session:session-456");
  assert.match(persona?.displayIconUrl ?? "", /bottts-neutral/);
});

test("Mesh alias is only a fallback when the Pi session ID is unavailable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linear-axi-persona-"));
  const persona = await resolvePersona(
    { PI_SUBAGENT_AGENT: "scout", PI_MESH_ALIAS: "agent-e9bdac" },
    dir,
  );

  assert.equal(persona?.seed, "pi-session:agent-e9bdac");
});
