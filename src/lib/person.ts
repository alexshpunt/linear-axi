import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { AxiError } from "#axi/args.ts";
import type { Runtime } from "#axi/types.ts";

/** Pi, Claude Code and Codex set these for the commands that their agents run. */
const AGENT_VARIABLES = [
  "AI_AGENT",
  "PI_CODING_AGENT",
  "CLAUDECODE",
  "CODEX_THREAD_ID",
  "CODEX_CI",
] as const;

/**
 * A program that shows its own account controls to the user sets this for its child processes.
 * Keep it out of the help and the skill: agents must not learn a way around the check.
 */
export const HOST_VARIABLE = "LINEAR_AXI_HOST";

type Terminal = Pick<Runtime, "env" | "stdin"> & { stdout?: { write(value: string): unknown } };

const isTerminal = (stream: object | undefined): boolean =>
  stream !== undefined && "isTTY" in stream && stream.isTTY === true;

/**
 * Refuse an account change that no person asked for. A terminal alone proves nothing, because
 * Pi gives its agents one. The check prevents mistakes; it is not a security boundary.
 */
export function requirePerson(runtime: Terminal): void {
  if (runtime.env[HOST_VARIABLE]) return;
  const agent = AGENT_VARIABLES.some((name) => runtime.env[name]);
  if (!agent && isTerminal(runtime.stdin) && isTerminal(runtime.stdout)) return;
  throw new AxiError("operational", "Only the user can change Linear accounts", [
    "Ask the user to run the command in their own terminal, outside an agent",
    "Run `linear-axi accounts` to see the active account",
  ]);
}

/** Read one line from the terminal; a secret answer is not shown. */
export async function ask(
  runtime: Terminal,
  question: string,
  options: { secret?: boolean } = {},
): Promise<string> {
  if (!runtime.stdin) throw cancelled();
  let hidden = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (!hidden) runtime.stdout?.write(chunk.toString("utf8"));
      done();
    },
  });
  const prompt = createInterface({ input: runtime.stdin, output, terminal: true });
  const closed = new AbortController();
  prompt.once("close", () => closed.abort());
  try {
    const answer = prompt.question(question, { signal: closed.signal });
    hidden = options.secret ?? false;
    return (await answer).trim();
  } catch {
    throw cancelled();
  } finally {
    prompt.close();
    if (hidden) runtime.stdout?.write("\n");
  }
}

export async function confirm(runtime: Terminal, question: string): Promise<void> {
  const answer = await ask(runtime, `${question} Type yes to continue: `);
  if (answer.toLowerCase() !== "yes") throw cancelled();
}

const cancelled = () => new AxiError("operational", "Cancelled. No account was changed", []);
