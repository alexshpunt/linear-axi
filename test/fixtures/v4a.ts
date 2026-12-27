/** Apply each hunk of a V4A diff where its old lines occur, which must be exactly one place. */
export function applyV4a(current: string, diff: string): string {
  let lines = current.split("\n");
  for (const hunk of diff.split("\n@@").slice(1)) {
    const body = hunk
      .split("\n")
      .slice(1)
      .filter((line) => !line.startsWith("***"));
    const side = (skip: string) =>
      body.filter((line) => !line.startsWith(skip)).map((line) => line.slice(1));
    const before = side("+");
    const found = lines.flatMap((_line, at) =>
      before.every((text, offset) => lines[at + offset] === text) ? [at] : [],
    );
    if (found.length !== 1) throw new Error(`${found.length} places for a hunk in\n${diff}`);
    lines = lines.toSpliced(found[0] ?? 0, before.length, ...side("-"));
  }
  return lines.join("\n");
}
