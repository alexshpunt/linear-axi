import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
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
  assert.equal(persona?.displayName, "Developer · Atlas");
  assert.match(persona?.displayIconUrl ?? "", /api\.dicebear\.com\/9\.x\/bottts\/png/);
  assert.match(persona?.displayIconUrl ?? "", /backgroundColor=6ca6ff/);
});

test("persona resolution uses the shared Pi config by default", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "linear-axi-cwd-"));
  const piDir = await mkdtemp(join(tmpdir(), "linear-axi-pi-"));
  const configDir = join(piDir, "config", "linear-axi");
  await mkdir(configDir, { recursive: true });
  await writeFile(
    join(configDir, "personas.json"),
    JSON.stringify({
      roles: {
        "project-manager": {
          agentId: "project-manager",
          displayName: "Project Manager · Compass",
          style: "bottts-neutral",
        },
      },
    }),
  );

  const persona = await resolvePersona(
    {
      PI_CODING_AGENT_DIR: piDir,
      PI_SUBAGENT_AGENT: "project-manager",
      PI_SESSION_ID: "session-789",
    },
    cwd,
  );

  assert.equal(persona?.displayName, "Project Manager · Compass");
  assert.equal(persona?.agentId, "project-manager");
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
