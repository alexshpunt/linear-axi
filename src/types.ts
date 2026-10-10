import type { Writable } from "node:stream";
import type { PersonaCommentClient, NativeSearchClient } from "./graphql.ts";
import type { StorageClient } from "./storage.ts";

export type InputRecord = Record<string, any>;
export type Renderable = string | InputRecord;

export interface ParsedFlags extends InputRecord {
  positionals: string[];
}

export interface ParseFlagOptions {
  array?: string[];
  boolean?: string[];
  example?: string;
}

export interface McpClientLike {
  listTools(): Promise<McpTool[]>;
  callTool(name: string, args: InputRecord): Promise<any>;
  finishAuth?(code: string): Promise<void>;
  logoutAuth?(): Promise<{ removed: boolean; tokenConfigured: boolean }>;
  close?(): Promise<void>;
}

/** Advertised MCP operation metadata; schemas are consumed only by the closed resource adapter. */
export interface McpTool {
  name: string;
  inputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface McpResult {
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

export interface Runtime {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdout: Pick<Writable, "write">;
  client: McpClientLike;
  mcpUrl: string;
  binPath?: string;
  personaClient?: PersonaCommentClient;
  searchClient?: NativeSearchClient;
  storageClient?: StorageClient;
}

export interface MainContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdout: Pick<Writable, "write">;
  client?: McpClientLike;
}
