import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AxiError } from "../args.ts";

/** Closed stages in the resource adapter; no backend text becomes a stage or reason. */
export type ResourceFailureStage = "CAPABILITIES" | "WORKSPACE" | "OPERATION" | "ISSUE_ENRICHMENT";
/** Allowlisted causes whose names may be shown without private backend diagnostics. */
export type ResourceFailureReason =
  | "AUTH_REQUIRED"
  | "PERMISSION_DENIED"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "CONNECTION_FAILED"
  | "BACKEND_REJECTED"
  | "INVALID_RESPONSE"
  | "IDENTITY_MISMATCH"
  | "CANCELLED"
  | "UNKNOWN";

const stageDescriptions: Record<ResourceFailureStage, string> = {
  CAPABILITIES: "fetching the available operations",
  WORKSPACE: "checking the workspace",
  OPERATION: "requesting the resource",
  ISSUE_ENRICHMENT: "reading additional issue fields",
};
const reasonDescriptions: Record<ResourceFailureReason, string> = {
  AUTH_REQUIRED: "Linear authorization is required.",
  PERMISSION_DENIED: "Linear denied access.",
  RATE_LIMITED: "Linear rate-limited the request.",
  TIMEOUT: "The request timed out.",
  CONNECTION_FAILED: "The connection failed.",
  BACKEND_REJECTED: "The backend reported a tool error; its underlying cause is unknown.",
  INVALID_RESPONSE: "The backend returned an invalid response.",
  IDENTITY_MISMATCH: "The returned workspace or resource did not match the request.",
  CANCELLED: "The request was cancelled.",
  UNKNOWN: "The backend did not provide a recognized safe cause.",
};
function description(stage: ResourceFailureStage, reason: ResourceFailureReason): string {
  return `Linear request failed while ${stageDescriptions[stage]}. ${reasonDescriptions[reason]} Do not retry automatically.`;
}

/** Describe only closed resource error codes; arbitrary exception text is never rendered. */
export function resourceFailureDescription(code: string): string | undefined {
  for (const stage of Object.keys(stageDescriptions) as ResourceFailureStage[]) {
    const prefix = `LINEAR_${stage}_`;
    if (!code.startsWith(prefix)) continue;
    const reason = code.slice(prefix.length);
    if (Object.hasOwn(reasonDescriptions, reason))
      return description(stage, reason as ResourceFailureReason);
  }
}

const internalReasons = new Map<string, ResourceFailureReason>([
  ["LINEAR_GRAPHQL_AUTH_REQUIRED", "AUTH_REQUIRED"],
  ["LINEAR_PERMISSION_DENIED", "PERMISSION_DENIED"],
  ["LINEAR_RATE_LIMITED", "RATE_LIMITED"],
  ["LINEAR_INVALID_RESPONSE", "INVALID_RESPONSE"],
  ["LINEAR_SCHEMA_INVALID", "INVALID_RESPONSE"],
  ["LINEAR_IDENTITY_MISMATCH", "IDENTITY_MISMATCH"],
]);
const transportReasons = new Map<string, ResourceFailureReason>([
  ["ETIMEDOUT", "TIMEOUT"],
  ["ESOCKETTIMEDOUT", "TIMEOUT"],
  ["UND_ERR_CONNECT_TIMEOUT", "TIMEOUT"],
  ["UND_ERR_HEADERS_TIMEOUT", "TIMEOUT"],
  ["UND_ERR_BODY_TIMEOUT", "TIMEOUT"],
  ["ECONNREFUSED", "CONNECTION_FAILED"],
  ["ECONNRESET", "CONNECTION_FAILED"],
  ["ENOTFOUND", "CONNECTION_FAILED"],
  ["EAI_AGAIN", "CONNECTION_FAILED"],
  ["ENETUNREACH", "CONNECTION_FAILED"],
  ["EHOSTUNREACH", "CONNECTION_FAILED"],
  ["EPIPE", "CONNECTION_FAILED"],
  ["UND_ERR_SOCKET", "CONNECTION_FAILED"],
  ["ABORT_ERR", "CANCELLED"],
]);

/** A public safe code. Private exception messages and responses are deliberately not retained. */
export class ResourceOperationFailure extends AxiError {
  constructor(stage: ResourceFailureStage, reason: ResourceFailureReason) {
    super("operational", `LINEAR_${stage}_${reason}`, [description(stage, reason)]);
  }
}

/** Preserve the original adapter stage, or classify bounded structured evidence without guessing. */
export function resourceOperationFailure(
  stage: ResourceFailureStage,
  error: unknown,
): ResourceOperationFailure {
  if (error instanceof ResourceOperationFailure) return error;
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 4 && current instanceof Error && !seen.has(current); depth++) {
    seen.add(current);
    if (current instanceof UnauthorizedError)
      return new ResourceOperationFailure(stage, "AUTH_REQUIRED");
    if (current instanceof StreamableHTTPError) {
      if (current.code === 401) return new ResourceOperationFailure(stage, "AUTH_REQUIRED");
      if (current.code === 403) return new ResourceOperationFailure(stage, "PERMISSION_DENIED");
      if (current.code === 429) return new ResourceOperationFailure(stage, "RATE_LIMITED");
    }
    if (current instanceof DOMException) {
      if (current.name === "TimeoutError") return new ResourceOperationFailure(stage, "TIMEOUT");
      if (current.name === "AbortError") return new ResourceOperationFailure(stage, "CANCELLED");
    }
    const internal = internalReasons.get(current.message);
    if (internal) return new ResourceOperationFailure(stage, internal);
    const code = (current as Error & { code?: unknown }).code;
    const transport = typeof code === "string" ? transportReasons.get(code) : undefined;
    if (transport) return new ResourceOperationFailure(stage, transport);
    current = current.cause;
  }
  return new ResourceOperationFailure(stage, "UNKNOWN");
}
