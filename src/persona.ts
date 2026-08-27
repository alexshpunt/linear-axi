import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { piAgentDir } from "./config.ts";

export interface PersonaProfile {
  displayName: string;
  agentId: string;
  style?: string;
  backgroundColor?: string | string[];
  teamColors?: Record<string, string | string[]>;
}

export interface PersonaConfig {
  roles: Record<string, PersonaProfile>;
}

export interface ResolvedPersona extends PersonaProfile {
  role: string;
  seed: string;
  displayIconUrl: string;
}

/** Resolve a stable session persona for the active Pi subagent. */
export async function resolvePersona(
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
): Promise<ResolvedPersona | null> {
  const configuredPath = env.LINEAR_AXI_PERSONA_CONFIG ?? env.LINEAR_PERSONA_CONFIG;
  const configPath =
    configuredPath ?? join(piAgentDir(env), "config", "linear-axi", "personas.json");
  if (
    !configuredPath &&
    !(await fileExists(configPath)) &&
    !env.PI_SESSION_ID?.trim() &&
    !env.PI_MESH_ALIAS?.trim()
  )
    return null;
  const config =
    configuredPath || (await fileExists(configPath))
      ? await readPersonaConfig(configPath)
      : { roles: {} };
  const role = activeAgent(env);
  const profile = config.roles?.[role] ?? {
    agentId: role,
    displayName: displayNameForAgent(role),
    style: "bottts-neutral",
  };
  const displayName = profile.displayName ?? displayNameForAgent(role);

  const team = env.LINEAR_AXI_TEAM ?? env.LINEAR_TEAM;
  const colors =
    team && profile.teamColors?.[team] !== undefined
      ? profile.teamColors[team]
      : profile.backgroundColor;
  const meshAlias = await resolveMeshAlias(env, cwd);
  const sessionId = env.PI_SESSION_ID?.trim();
  const seedIdentity = sessionId ?? meshAlias ?? role;
  const seed = personaSeed(seedIdentity);
  const style = profile.style ?? "bottts-neutral";
  const params = new URLSearchParams({
    seed,
    ...(colors ? { backgroundColor: normalizeColors(colors) } : {}),
  });

  return {
    ...profile,
    displayName,
    role,
    seed,
    displayIconUrl: `https://api.dicebear.com/9.x/${encodeURIComponent(style)}/png?${params}`,
  };
}

/** Build the stable identity seed used by a persona avatar. */
export function personaSeed(sessionIdentity: string): string {
  return `pi-session:${sessionIdentity}`;
}

function activeAgent(env: NodeJS.ProcessEnv): string {
  return (
    [env.LINEAR_AXI_ROLE, env.PI_AGENT_ROLE, env.PI_SUBAGENT_AGENT]
      .find((value) => value?.trim())
      ?.trim() ?? "pi"
  );
}

function displayNameForAgent(agent: string): string {
  return agent.length > 0 ? agent[0].toLocaleUpperCase() + agent.slice(1) : "Pi";
}

async function readPersonaConfig(path: string): Promise<PersonaConfig> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Unable to read Linear persona configuration: ${path}`, { cause: error });
  }
  const record = value as { roles?: unknown };
  if (!value || typeof value !== "object" || !record.roles || typeof record.roles !== "object") {
    throw new Error(`Invalid Linear persona configuration: ${path}`);
  }
  return value as PersonaConfig;
}

async function resolveMeshAlias(env: NodeJS.ProcessEnv, cwd: string): Promise<string | null> {
  const configured = env.PI_MESH_ALIAS;
  if (configured?.trim()) return configured.trim();
  const sessionId = env.PI_SESSION_ID;
  if (!sessionId) return null;

  try {
    const identity = JSON.parse(
      await readFile(join(cwd, ".mesh", `identity-${sessionId}.json`), "utf8"),
    ) as { alias?: unknown };
    return typeof identity.alias === "string" && identity.alias.trim()
      ? identity.alias.trim()
      : null;
  } catch {
    return null;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function normalizeColors(value: string | string[]): string {
  const colors = Array.isArray(value) ? value : [value];
  return colors.map((color) => color.replace(/^#/, "")).join(",");
}
