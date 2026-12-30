import { readFile, rename, rm, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const BUSY_CODES = ["EPERM", "EACCES", "EBUSY"];
const BUSY_MS = 2000;
const RETRY_MS = 20;
/** A process writes its number directly after it made the lock file. */
const EMPTY_LOCK_MS = 10_000;

/** Windows refuses an access to a file that another process reads, replaces or removes now. */
export function isWindowsBusy(error: unknown): boolean {
  if (process.platform !== "win32") return false;
  return BUSY_CODES.includes((error as NodeJS.ErrnoException).code ?? "");
}

/** Put a complete file in the place of another one, which other processes can read at this time. */
export async function replaceFile(from: string, to: string): Promise<void> {
  const deadline = Date.now() + BUSY_MS;
  for (;;) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (!isWindowsBusy(error) || Date.now() >= deadline) throw error;
      await delay(RETRY_MS);
    }
  }
}

async function isAbandoned(lock: string): Promise<boolean> {
  const owner = Number(await readFile(lock, "utf8"));
  if (!owner) return Date.now() - (await stat(lock)).mtimeMs > EMPTY_LOCK_MS;
  try {
    process.kill(owner, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * Remove the lock of a process that does not run any more. Windows ends a process without a signal,
 * so a cancelled command cannot remove its own lock as on other systems.
 */
export async function removeAbandonedLock(lock: string): Promise<void> {
  if (process.platform !== "win32") return;
  try {
    if (await isAbandoned(lock)) await rm(lock, { force: true });
  } catch {
    // Another process removed or replaced the lock at the same time.
  }
}
