// Changes of a saved description or document text that never overwrite the edit of someone else.
import { createHash } from "node:crypto";
import { unsigned } from "#axi/api/patch.ts";
import { AxiError, usage } from "#axi/args.ts";
import { readTextFlag } from "#axi/lib/cli-helpers.ts";
import { valueText } from "#axi/lib/value-text.ts";
import { asArrayOfUnknown, asRecord, type InputRecord, type ParsedFlags } from "#axi/types.ts";

export const TEXT_EDIT_FLAGS = ["old", "new", "patch-file", "text-version"] as const;

interface TextField {
  /** Input field that holds the complete text. */
  field: "description" | "content";
  /** Command that shows the complete text and its version. */
  view: string;
}

/** The version of a text. It ignores the signature that each read adds to a file link. */
export function textVersion(text: string): string {
  return createHash("sha256").update(unsigned(text)).digest("hex").slice(0, 12);
}

/** Turn --old/--new or --patch-file into the partial edits of the save operation. */
export async function applyTextEdits(
  toolArgs: InputRecord,
  parsed: ParsedFlags,
  { field, view }: TextField,
  cwd: string,
): Promise<void> {
  const { old, new: next, "patch-file": file } = parsed;
  if (old === undefined && next === undefined && file === undefined) return;
  const help = [`Run \`${view}\` and copy the old text exactly`];
  if (toolArgs[field] !== undefined || parsed["text-version"] !== undefined)
    throw usage(
      `a partial edit cannot be combined with a complete ${field} or --text-version`,
      help,
    );
  if (file !== undefined) {
    if (old !== undefined || next !== undefined)
      throw usage("--patch-file cannot be combined with --old and --new", help);
    toolArgs.patch = await readPatch(valueText(file), cwd);
    return;
  }
  if (typeof old !== "string" || !old || typeof next !== "string")
    throw usage("a partial edit requires --old and --new", help);
  toolArgs.patch = [{ op: "replace", old_string: old, new_string: next }];
}

async function readPatch(path: string, cwd: string): Promise<unknown[]> {
  let operations: unknown[] | undefined;
  try {
    operations = asArrayOfUnknown(JSON.parse(await readTextFlag(path, cwd)));
  } catch (error) {
    if (error instanceof AxiError) throw error;
  }
  if (!operations?.length || !operations.every((operation) => asRecord(operation)))
    throw usage("--patch-file must hold a JSON array of edits", [
      'Example: [{"op":"replace","old_string":"a","new_string":"b"},{"op":"append","text":"\\n\\nc"}]',
      "Edits: replace (old_string, new_string, replace_all), insert_before and insert_after (anchor, text), prepend and append (text), replace_range (from, to, new_string)",
    ]);
  return operations;
}

/**
 * Let a complete text replace a saved one only if the caller has read the current version. The
 * replacement is sent as an edit of that version, so a change after this check is not lost.
 */
export function guardCompleteText(
  toolArgs: InputRecord,
  parsed: ParsedFlags,
  { field, view }: TextField,
  detail: unknown,
): void {
  const next = toolArgs[field];
  const stored = valueText(asRecord(detail)?.[field] ?? "");
  const version = parsed["text-version"];
  if (typeof next !== "string") {
    if (version === undefined) return;
    throw usage(`--text-version needs a complete ${field}`, [
      `Add --${field} or --${field}-file, or remove --text-version`,
    ]);
  }
  // An empty text has no version to show. A given version means that the caller read a text.
  if (stored === "" && version === undefined) return;
  if (version === undefined)
    throw usage(`--text-version is required to replace the complete ${field}`, [
      "Use --old <text> --new <text> to change a part of it",
      `Run \`${view}\` and pass its textVersion to replace all of it`,
    ]);
  if (version !== textVersion(stored))
    throw new AxiError("operational", `The ${field} changed after you read it. Nothing was saved`, [
      `Run \`${view}\`, apply your change to the current text and save it again`,
    ]);
  delete toolArgs[field];
  if (textVersion(next) !== version)
    toolArgs.patch = [{ op: "replace", old_string: stored, new_string: next }];
}
