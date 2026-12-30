import assert from "node:assert/strict";
import { stat } from "node:fs/promises";

export const windows = process.platform === "win32";

/** Windows ends a process without a signal, so the process cannot clean up. */
export const needsSignals = { skip: windows && "Windows has no signals" };
export const needsSockets = { skip: windows && "the broker runs only on Unix" };

/** Check that only the owner can use a file. Windows keeps access rights in another place. */
export async function assertOwnerOnly(file: string): Promise<void> {
  if (!windows) assert.equal((await stat(file)).mode & 0o777, 0o600);
}
