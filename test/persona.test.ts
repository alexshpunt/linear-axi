import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { personaSeed, resolvePersona } from "../src/persona.ts";

test("persona seed stays stable across issues and encodes the configured identity", () => {
  assert.equal(
    personaSeed("developer", "dev-03", "Developer · Atlas"),
    "developer:dev-03:Developer · Atlas",
  );
});

test("persona resolution uses project config and team color without changing the seed", async () => {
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
          scale: 1.25,
          backgroundColor: "77dd77",
          teamColors: { ide: "6ca6ff" },
        },
      },
    }),
  );

  const persona = await resolvePersona({
    LINEAR_AXI_PERSONA_CONFIG: path,
    PI_SUBAGENT_AGENT: "developer",
    LINEAR_AXI_TEAM: "ide",
  });

  assert.equal(persona?.seed, "developer:dev-03:Developer · Atlas");
  assert.equal(persona?.displayName, "Developer · Atlas");
  assert.match(persona?.displayIconUrl ?? "", /api\.dicebear\.com\/9\.x\/bottts\/png/);
  assert.match(persona?.displayIconUrl ?? "", /backgroundColor=6ca6ff/);
  assert.match(persona?.displayIconUrl ?? "", /scale=1\.25/);
});

test("persona seed uses the Mesh alias when one is provided", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linear-axi-persona-"));
  const path = join(dir, "personas.json");
  await writeFile(
    path,
    JSON.stringify({
      roles: { developer: { agentId: "dev-03", displayName: "Developer · Atlas" } },
    }),
  );

  const persona = await resolvePersona(
    {
      LINEAR_AXI_PERSONA_CONFIG: path,
      PI_SUBAGENT_AGENT: "developer",
      PI_MESH_ALIAS: "agent-e9bdac",
    },
    dir,
  );

  assert.equal(persona?.seed, "developer:agent-e9bdac:Developer · Atlas");
  assert.match(persona?.displayIconUrl ?? "", /bottts-neutral/);
});

test("persona resolution fails closed for an unknown active role", async () => {
  const dir = await mkdtemp(join(tmpdir(), "linear-axi-persona-"));
  const path = join(dir, "personas.json");
  await writeFile(path, JSON.stringify({ roles: {} }));

  await assert.rejects(
    () => resolvePersona({ LINEAR_AXI_PERSONA_CONFIG: path, PI_SUBAGENT_AGENT: "qa" }),
    /No Linear persona is configured for role: qa/,
  );
});
