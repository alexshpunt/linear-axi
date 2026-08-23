import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface PersonaProfile {
  displayName: string;
  agentId: string;
  style?: string;
  /** Uniform DiceBear scale; 1.25 is the Bottts Neutral Close Up preset. */
  scale?: number;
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

/** Load and resolve the persona configured for the active agent role. */
export async function resolvePersona(
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
): Promise<ResolvedPersona | null> {
  const configuredPath = env.LINEAR_AXI_PERSONA_CONFIG ?? env.LINEAR_PERSONA_CONFIG;
  const configPath = configuredPath ?? join(cwd, ".pi", "linear-axi", "personas.json");
  if (!configuredPath && !(await fileExists(configPath))) return null;

  const config = await readPersonaConfig(configPath);
  const role = env.LINEAR_AXI_ROLE ?? env.PI_AGENT_ROLE ?? env.PI_SUBAGENT_AGENT;
  if (!role) throw new Error("LINEAR persona configuration requires an active agent role");

  const profile = config.roles?.[role];
  if (!profile) throw new Error(`No Linear persona is configured for role: ${role}`);
  if (!profile.displayName?.trim())
    throw new Error(`Linear persona for role ${role} has no display name`);
  if (!profile.agentId?.trim()) throw new Error(`Linear persona for role ${role} has no agent ID`);

  const team = env.LINEAR_AXI_TEAM ?? env.LINEAR_TEAM;
  const colors =
    team && profile.teamColors?.[team] !== undefined
      ? profile.teamColors[team]
      : profile.backgroundColor;
  const meshAlias = await resolveMeshAlias(env, cwd);
  const seedIdentity = meshAlias ?? profile.agentId;
  const seed = personaSeed(role, profile.agentId, profile.displayName, seedIdentity);
  const style = profile.style ?? "bottts-neutral";
  const params = new URLSearchParams({
    seed,
    ...(profile.scale !== undefined ? { scale: String(Math.round(profile.scale * 100)) } : {}),
    ...(colors ? { backgroundColor: normalizeColors(colors) } : {}),
  });

  return {
    ...profile,
    role,
    seed,
    displayIconUrl: `https://api.dicebear.com/9.x/${encodeURIComponent(style)}/png?${params}`,
  };
}

/** Build the stable identity seed used by a persona avatar. */
export function personaSeed(
  role: string,
  agentId: string,
  displayName: string,
  seedIdentity = agentId,
): string {
  return `${role}:${seedIdentity}:${displayName}`;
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
