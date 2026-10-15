import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

export interface AppTokenProviderOptions {
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  cachePath?: string;
  /** Non-secret operator scope config; explicit environment scopes take precedence. */
  scopePath?: string;
}

/** Provides a Linear app token without exposing credentials to callers. */
export class LinearAppTokenProvider {
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly cachePath: string;
  private readonly scopePath: string;

  constructor({ env, fetchImpl = fetch, cachePath, scopePath }: AppTokenProviderOptions) {
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.cachePath = cachePath ?? env.LINEAR_AXI_TOKEN_FILE ?? defaultTokenPath(env);
    this.scopePath =
      scopePath ??
      env.LINEAR_AXI_APP_SCOPE_FILE ??
      join(
        env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"),
        "config",
        "linear-axi",
        "app-scope.json",
      );
  }

  async getToken(forceRefresh = false): Promise<string> {
    const configured = this.env.LINEAR_AXI_MCP_TOKEN ?? this.env.LINEAR_MCP_TOKEN;
    if (configured) return configured;

    if (!forceRefresh) {
      const cached = await this.readCache();
      if (cached && cached.expiresAt > Date.now() + 30_000) return cached.accessToken;
    }

    const clientId = this.env.LINEAR_AXI_CLIENT_ID ?? this.env.LINEAR_CLIENT_ID;
    const clientSecret = this.env.LINEAR_AXI_CLIENT_SECRET ?? this.env.LINEAR_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error(
        "Linear persona comments require LINEAR_AXI_MCP_TOKEN or LINEAR_AXI_CLIENT_ID and LINEAR_AXI_CLIENT_SECRET",
      );
    }

    const body = new URLSearchParams({
      grant_type: "client_credentials",
      scope: await this.requestedScope(),
      client_id: clientId,
      client_secret: clientSecret,
    });
    const response = await this.fetchImpl(
      this.env.LINEAR_AXI_TOKEN_URL ?? "https://api.linear.app/oauth/token",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      },
    );
    const payload = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!response.ok) {
      const detail = payload.error_description ?? payload.error;
      throw new Error(
        `Linear app token request failed (${response.status})${detail ? `: ${detail}` : ""}`,
      );
    }
    if (!payload.access_token)
      throw new Error("Linear app token response did not include access_token");

    const expiresAt = Date.now() + Math.max(0, (payload.expires_in ?? 3600) * 1000);
    await this.writeCache({ accessToken: payload.access_token, expiresAt });
    return payload.access_token;
  }

  private async requestedScope(): Promise<string> {
    if (this.env.LINEAR_AXI_TOKEN_SCOPE !== undefined) return this.env.LINEAR_AXI_TOKEN_SCOPE;
    let value: unknown;
    try {
      value = JSON.parse(await readFile(this.scopePath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "read,comments:create";
      throw new Error("LINEAR_INVALID_APP_SCOPE_CONFIG");
    }
    const scope =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as { scope?: unknown }).scope
        : undefined;
    const names = typeof scope === "string" ? scope.split(",") : [];
    if (
      !names.length ||
      new Set(names).size !== names.length ||
      names.some(
        (name) =>
          ![
            "read",
            "write",
            "issues:create",
            "comments:create",
            "app:assignable",
            "webhook",
          ].includes(name),
      )
    )
      throw new Error("LINEAR_INVALID_APP_SCOPE_CONFIG");
    return scope as string;
  }
  async clearCache(): Promise<void> {
    try {
      await rm(this.cachePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private async readCache(): Promise<CachedToken | null> {
    try {
      const value = JSON.parse(await readFile(this.cachePath, "utf8")) as Partial<CachedToken>;
      if (typeof value.accessToken !== "string" || typeof value.expiresAt !== "number") return null;
      return value as CachedToken;
    } catch {
      return null;
    }
  }

  private async writeCache(value: CachedToken): Promise<void> {
    await mkdir(dirname(this.cachePath), { recursive: true });
    await writeFile(this.cachePath, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    await chmod(this.cachePath, 0o600);
  }
}

function defaultTokenPath(env: NodeJS.ProcessEnv): string {
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "linear-axi", "app-token.json");
}
