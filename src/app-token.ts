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
}

/** Provides a Linear app token without exposing credentials to callers. */
export class LinearAppTokenProvider {
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly cachePath: string;

  constructor({ env, fetchImpl = fetch, cachePath }: AppTokenProviderOptions) {
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.cachePath = cachePath ?? env.LINEAR_AXI_TOKEN_FILE ?? defaultTokenPath(env);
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
      scope: this.env.LINEAR_AXI_TOKEN_SCOPE ?? "read,comments:create",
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
