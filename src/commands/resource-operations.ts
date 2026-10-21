import { constants } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import formats from "ajv-formats";
import type { FormatsPlugin } from "ajv-formats";
import { parseFlags, usage } from "../args.ts";
import { renderToon } from "../format.ts";
import { extractData } from "../lib/mcp-tools.ts";
import {
  ResourceOperationFailure,
  resourceOperationFailure,
  resourceFailureDescription,
} from "../lib/resource-failure.ts";
import { isLinearOperation, isReadOnlyOperation } from "../lib/operation-catalog.ts";
import type { LinearOperation } from "../lib/operation-catalog.ts";
import { WORKFLOW_OPERATIONS, type WorkflowOperation } from "../native-workflow.ts";
import type { InputRecord, McpTool, Runtime } from "../types.ts";

const nativeOperations = new Set<string>(WORKFLOW_OPERATIONS);

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
interface AvailableOperation extends McpTool {
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}
export type OperationEffect = "applied" | "not-applied" | "unknown";
/** One backend invocation. Data is JSON so nested resources remain lossless in compact TOON. */
export interface OperationReceipt {
  workspace: string;
  operation: LinearOperation;
  effect: OperationEffect;
  data: string;
  error?: string;
  /** Generated create UUID or existing target UUID, retained after an uncertain save. */
  targetId?: string;
}

/** Internal provider transport only; it does not register another agent tool family. */
export async function resourceOperationCommand(args: string[], runtime: Runtime): Promise<string> {
  const parsed = parseFlags(args, {
    boolean: ["help"],
    example: "resources capabilities --workspace example",
  });
  if (parsed.help)
    return "usage: linear-axi resources capabilities --workspace <slug>\nusage: linear-axi resources invoke <approved-operation> --workspace <slug> --input-file <local-json-file>\ndescription: Internal provider transport. Reads only approved live schemas, checks workspace and input before invoking a closed-catalog operation. Inputs are at most 2 MiB. Mutation failures after dispatch are unknown and never retried. The caller owns target-specific approval and saved-resource verification.\n";
  const [action, operation] = parsed.positionals;
  const flags = new Set([
    "positionals",
    "workspace",
    ...(action === "invoke" ? ["input-file"] : []),
  ]);
  if (
    !["capabilities", "invoke"].includes(action) ||
    parsed.positionals.length !== (action === "invoke" ? 2 : 1) ||
    !Object.keys(parsed).every((key) => flags.has(key)) ||
    !/^[A-Za-z0-9_-]+$/u.test(parsed.workspace ?? "")
  )
    throw usage("invalid resource operation");
  if (action === "invoke" && !isLinearOperation(operation))
    throw new Error("LINEAR_RESOURCE_UNSUPPORTED");
  // Bounded local input is checked before even a read-only network call.
  const input =
    action === "invoke" ? await readInput(parsed["input-file"], runtime.cwd) : undefined;
  let available: AvailableOperation[];
  try {
    available = await availableOperations(runtime);
  } catch (error) {
    throw resourceOperationFailure("CAPABILITIES", error);
  }
  try {
    await verifyWorkspace(runtime, parsed.workspace);
  } catch (error) {
    throw resourceOperationFailure("WORKSPACE", error);
  }
  if (action === "capabilities") {
    return renderToon({
      capabilities: {
        workspace: parsed.workspace,
        items: available
          .filter((tool) => isLinearOperation(tool.name))
          .map((tool) => ({
            name: tool.name,
            inputSchema: JSON.stringify(tool.inputSchema),
            annotations: JSON.stringify(tool.annotations ?? {}),
          })),
      },
    });
  }
  const tool = available.find((tool) => tool.name === operation);
  if (!tool) throw new Error("LINEAR_RESOURCE_UNSUPPORTED");
  try {
    validateInput(tool.inputSchema, input!);
  } catch (error) {
    if (error instanceof Error && error.message === "LINEAR_SCHEMA_INVALID")
      throw resourceOperationFailure("CAPABILITIES", error);
    throw error;
  }
  const receipt: OperationReceipt = {
    workspace: parsed.workspace,
    operation: operation as LinearOperation,
    effect: "not-applied",
    data: "null",
  };
  if (nativeOperations.has(operation)) {
    try {
      const native = await runtime.searchClient!.invokeWorkflow!(
        operation as WorkflowOperation,
        input!,
        parsed.workspace,
      );
      if (!["applied", "not-applied", "unknown"].includes(native.effect))
        throw new Error("LINEAR_INVALID_RESPONSE");
      receipt.effect = native.effect;
      if (native.targetId) receipt.targetId = native.targetId;
      receipt.data = JSON.stringify(native.data);
      if (receipt.data === undefined) throw new Error("LINEAR_INVALID_RESPONSE");
      if (native.error !== undefined) {
        receipt.error = resourceOperationFailure("OPERATION", new Error(native.error)).message;
        receipt.data = "null";
        if (isReadOnlyOperation(receipt.operation)) receipt.effect = "not-applied";
      }
    } catch (error) {
      receipt.effect = isReadOnlyOperation(receipt.operation) ? "not-applied" : "unknown";
      receipt.data = "null";
      receipt.error = resourceOperationFailure("OPERATION", error).message;
    }
    return renderOperationReceipt(receipt);
  }
  try {
    const result = await runtime.client.callTool(operation, input!);
    if (result?.isError) {
      receipt.effect = isReadOnlyOperation(receipt.operation) ? "not-applied" : "unknown";
      receipt.error = new ResourceOperationFailure("OPERATION", "BACKEND_REJECTED").message;
    } else {
      receipt.effect = "applied";
      let data = extractData(result);
      if (operation === "get_issue") {
        try {
          data = await enrichIssueEstimate(data, input!, parsed.workspace, runtime);
        } catch (error) {
          throw resourceOperationFailure("ISSUE_ENRICHMENT", error);
        }
      }
      receipt.data = JSON.stringify(data);
      if (receipt.data === undefined) throw new Error("LINEAR_INVALID_RESPONSE");
    }
  } catch (error) {
    receipt.effect = isReadOnlyOperation(receipt.operation) ? "not-applied" : "unknown";
    receipt.error = resourceOperationFailure("OPERATION", error).message;
    receipt.data = "null";
  }
  return renderOperationReceipt(receipt);
}

function renderOperationReceipt(receipt: OperationReceipt): string {
  const diagnosis = receipt.error && resourceFailureDescription(receipt.error);
  return renderToon({ invocation: receipt, ...(diagnosis ? { diagnosis } : {}) });
}
// Native App authorization is independent of MCP. Only enrich correlated issue identities.
async function enrichIssueEstimate(
  data: unknown,
  input: InputRecord,
  workspace: string,
  runtime: Runtime,
): Promise<unknown> {
  if (!runtime.searchClient?.readIssueEstimate || (object(data) && Object.hasOwn(data, "estimate")))
    return data;
  if (!object(data)) throw new Error("LINEAR_INVALID_RESPONSE");
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
  const issueId = data.uuid ?? data.id;
  const identifier = data.identifier ?? data.id;
  if (
    typeof issueId !== "string" ||
    !uuidPattern.test(issueId) ||
    typeof identifier !== "string" ||
    !/^[A-Za-z0-9_]+-[0-9]+$/u.test(identifier)
  )
    throw new Error("LINEAR_INVALID_RESPONSE");
  if (
    (data.id !== identifier && data.id !== issueId) ||
    typeof input.id !== "string" ||
    (input.id !== identifier && input.id.toLowerCase() !== issueId.toLowerCase())
  )
    throw new Error("LINEAR_IDENTITY_MISMATCH");
  const estimate = await runtime.searchClient.readIssueEstimate({ workspace, issueId, identifier });
  if (estimate.id !== issueId.toLowerCase() || estimate.identifier !== identifier)
    throw new Error("LINEAR_IDENTITY_MISMATCH");
  if (
    estimate.estimate !== null &&
    (typeof estimate.estimate !== "number" || !Number.isFinite(estimate.estimate))
  )
    throw new Error("LINEAR_INVALID_RESPONSE");
  return { ...data, estimate: estimate.estimate };
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function availableOperations(runtime: Runtime): Promise<AvailableOperation[]> {
  const tools = await runtime.client.listTools();
  if (!Array.isArray(tools)) throw new Error("LINEAR_INVALID_RESPONSE");
  const available: AvailableOperation[] = [];
  const seen = new Set<string>();
  for (const tool of tools) {
    if (!isLinearOperation(tool.name) || nativeOperations.has(tool.name)) continue;
    const candidate = tool as Partial<AvailableOperation>;
    if (seen.has(tool.name) || !object(candidate.inputSchema))
      throw new Error("LINEAR_SCHEMA_INVALID");
    if (candidate.annotations !== undefined && !object(candidate.annotations))
      throw new Error("LINEAR_SCHEMA_INVALID");
    available.push(candidate as AvailableOperation);
    seen.add(tool.name);
  }
  if (runtime.searchClient?.workflowCapabilities && runtime.searchClient.invokeWorkflow) {
    for (const tool of runtime.searchClient.workflowCapabilities()) {
      if (!nativeOperations.has(tool.name) || !object(tool.inputSchema) || seen.has(tool.name))
        throw new Error("LINEAR_SCHEMA_INVALID");
      available.push(tool);
      seen.add(tool.name);
    }
  }
  return available.sort((a, b) => a.name.localeCompare(b.name));
}

async function verifyWorkspace(runtime: Runtime, workspace: string): Promise<void> {
  const result = await runtime.client.callTool("get_workspace", {});
  if (result?.isError) throw new ResourceOperationFailure("WORKSPACE", "BACKEND_REJECTED");
  const value = extractData(result);
  if (!object(value)) throw new ResourceOperationFailure("WORKSPACE", "INVALID_RESPONSE");
  if (value.url !== `https://linear.app/${workspace}`)
    throw new ResourceOperationFailure("WORKSPACE", "IDENTITY_MISMATCH");
}

async function readInput(filename: unknown, cwd: string): Promise<InputRecord> {
  if (typeof filename !== "string" || !filename || filename.includes("://"))
    throw new Error("LINEAR_INPUT_INVALID");
  let file;
  try {
    file = await open(
      path.resolve(cwd, filename),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = await file.stat();
    if (!info.isFile()) throw new Error("LINEAR_INPUT_INVALID");
    if (info.size > MAX_INPUT_BYTES) throw new Error("LINEAR_INPUT_TOO_LARGE");
    const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
      size += bytesRead;
      if (size > MAX_INPUT_BYTES) throw new Error("LINEAR_INPUT_TOO_LARGE");
      if (!bytesRead) break;
    }
    const input = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)),
    );
    if (!object(input)) throw new Error("LINEAR_INPUT_INVALID");
    return input;
  } catch (error) {
    if (error instanceof Error && error.message === "LINEAR_INPUT_TOO_LARGE") throw error;
    throw new Error("LINEAR_INPUT_INVALID");
  } finally {
    await file?.close();
  }
}

// Omitted additionalProperties must not silently accept invented fields. Explicit map schemas stay open.
function closeNamedObjects(schema: unknown): unknown {
  if (!object(schema)) return schema;
  const closed = { ...schema };
  if (object(schema.properties) && schema.additionalProperties === undefined)
    closed.additionalProperties = false;
  for (const key of ["properties", "patternProperties", "$defs", "definitions"]) {
    if (object(schema[key]))
      closed[key] = Object.fromEntries(
        Object.entries(schema[key]).map(([name, value]) => [name, closeNamedObjects(value)]),
      );
  }
  for (const key of [
    "items",
    "additionalProperties",
    "unevaluatedProperties",
    "contains",
    "propertyNames",
    "not",
    "if",
    "then",
    "else",
  ])
    if (object(schema[key])) closed[key] = closeNamedObjects(schema[key]);
  for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"])
    if (Array.isArray(schema[key])) closed[key] = schema[key].map(closeNamedObjects);
  return closed;
}
function validateInput(schema: Record<string, unknown>, input: InputRecord): void {
  if (schema.type !== "object" || !object(schema.properties ?? {}))
    throw new Error("LINEAR_SCHEMA_INVALID");
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  if (Object.keys(input).some((key) => !Object.hasOwn(properties, key)))
    throw new Error("LINEAR_INPUT_INVALID");
  // Some published schemas omit minLength on identities; empty targets never authorize a call.
  if (
    Object.entries(input).some(
      ([key, value]) =>
        /^(?:id|query|issue|project|team|user|diff|release|template|milestone|parentId|[A-Za-z]+Id)$/u.test(
          key,
        ) &&
        typeof value === "string" &&
        !value.trim(),
    )
  )
    throw new Error("LINEAR_INPUT_INVALID");
  let validate;
  try {
    const options = {
      strictSchema: true,
      strictTypes: false,
      strictTuples: false,
      strictRequired: false,
      coerceTypes: false,
      useDefaults: false,
      removeAdditional: false,
      logger: false as const,
    };
    const ajv =
      typeof schema.$schema === "string" && schema.$schema.includes("2020-12")
        ? new Ajv2020(options)
        : new Ajv(options);
    (formats as unknown as FormatsPlugin)(ajv);
    validate = ajv.compile(closeNamedObjects(schema));
    if (validate.$async) throw new Error("LINEAR_SCHEMA_INVALID");
  } catch {
    throw new Error("LINEAR_SCHEMA_INVALID");
  }
  if (!validate(input)) throw new Error("LINEAR_INPUT_INVALID");
}
