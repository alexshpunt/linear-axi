// The package as a user installs it: no checkout, no Pi and nothing but Node in PATH.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { jsonRecord } from "./fixtures/json.ts";
import { ISSUE_ID, linearWorkspace, TEXT } from "./fixtures/linear-workspace.ts";
import { windows } from "./fixtures/posix.ts";

const execute = promisify(execFile);
const packageRoot = fileURLToPath(new URL("..", import.meta.url));

void test(
  "the installed command works in a shell without Pi and without a checkout",
  { timeout: 240_000, skip: windows && "the test needs a Unix shell" },
  async (t) => {
    const { root, env, run, find } = await linearWorkspace(t);
    const packed = await execute("npm", ["pack", "--json", "--pack-destination", root], {
      cwd: packageRoot,
    });
    const [archive] = JSON.parse(packed.stdout.slice(packed.stdout.indexOf("[\n"))) as unknown[];
    const { filename } = jsonRecord(JSON.stringify(archive));
    const prefix = join(root, "installed");
    await execute("npm", [
      "install",
      "--global",
      "--prefix",
      prefix,
      "--prefer-offline",
      "--no-audit",
      "--no-fund",
      join(root, String(filename)),
    ]);
    const onlyNode = join(root, "only-node");
    await mkdir(onlyNode);
    await symlink(process.execPath, join(onlyNode, "node"));

    const { PI_CODING_AGENT_DIR: _pi, ...clean } = env;
    clean.PATH = [join(prefix, "bin"), onlyNode].join(":");
    const ok = async (...args: string[]) => {
      const { code, output } = await run(args, ["linear-axi"], clean);
      assert.equal(code, 0, output);
      return output;
    };
    assert.match(await ok("--help"), /^usage: linear-axi/u);
    assert.match(await ok("accounts"), /account: Work/u);
    assert.match(await ok("issues", "list", "--all-projects"), /Fix login/u);
    await ok("issues", "update", "--id", "ENG-1", "--old", "first version", "--new", "release");
    assert.equal(find("issue", ISSUE_ID)?.description, TEXT.replace("first version", "release"));

    // A host tests against the same package: its fixture starts the installed command.
    const testing = join(prefix, "lib/node_modules/@alexshpunt/linear-axi/dist/testing.js");
    const { createMcpRequestCountFixture } = (await import(
      pathToFileURL(testing).href
    )) as typeof import("./testing.ts");
    const host = await createMcpRequestCountFixture();
    t.after(() => host.close());
    await host.readProject();
    assert.equal(host.snapshot().project, 1);
  },
);
