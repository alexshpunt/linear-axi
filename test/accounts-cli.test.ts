import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_PATH as cli } from "./fixtures/cli-path.ts";
import { fixtureString } from "./fixtures/http.ts";
import { jsonRecord } from "./fixtures/json.ts";

const network = new URL("./fixtures/app-renewal-network.mjs", import.meta.url).href;
const keys = { Work: "synthetic-work-key", Home: "synthetic-home-key" };
// `script` of util-linux gives the command a real terminal.
const needsTerminal = { skip: process.platform === "linux" ? false : "needs script(1)" };

interface Result {
  code: number | null;
  output: string;
}

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "linear-accounts-")));
  const used: string[] = [];
  const server = createServer((request, response) => {
    const key = request.headers.authorization ?? "";
    used.push(key);
    const name = Object.entries(keys).find(([, value]) => value === key)?.[0];
    response.setHeader("content-type", "application/json");
    if (!name) {
      response.writeHead(401).end("{}");
      return;
    }
    const slug = name.toLowerCase();
    const organization = { id: `org-${slug}`, name: `${name} workspace`, urlKey: slug };
    response.end(
      JSON.stringify({ data: { viewer: { id: `user-${slug}`, name: "Fixture", organization } } }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const repository = join(root, "repository");
  const elsewhere = join(root, "elsewhere");
  await mkdir(repository);
  await mkdir(elsewhere);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    PI_CODING_AGENT_DIR: join(root, "agent"),
    CODEX_CONFIG: join(root, "absent.toml"),
    LINEAR_TEST_HTTP_ORIGIN: origin,
    LINEAR_AXI_GRAPHQL_URL: `${origin}/graphql`,
    LINEAR_AXI_MCP_URL: `${origin}/mcp`,
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...args],
      {
        cwd,
        stdio: "pipe",
      },
    );
  git(repository, "init", "-q");

  /** Run without a terminal, as an agent does. */
  const run = (cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}): Promise<Result> =>
    collect(
      spawn(process.execPath, ["--import", network, cli, ...args], {
        cwd,
        env: { ...env, ...extra },
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  /** Run in a real terminal and type the answer when the question appears. */
  const type = (
    cwd: string,
    args: string[],
    answer?: string,
    extra: NodeJS.ProcessEnv = {},
  ): Promise<Result> => {
    const command = [process.execPath, "--import", network, cli, ...args]
      .map((part) => `'${part}'`)
      .join(" ");
    const child = spawn("script", ["-qec", command, "/dev/null"], {
      cwd,
      env: { ...env, TERM: "xterm", ...extra },
      stdio: ["pipe", "pipe", "pipe"],
    });
    return collect(child, answer);
  };
  const activeKey = async (cwd: string) => {
    used.length = 0;
    const { code, output } = await run(cwd, ["auth", "status", "--json"]);
    assert.equal(code, 0, output);
    return { name: jsonRecord(output.trim()).name, key: used.at(-1) };
  };
  return { root, repository, elsewhere, run, type, git, activeKey };
}

function collect(child: ReturnType<typeof spawn>, answer?: string): Promise<Result> {
  let output = "";
  let answered = false;
  const receive = (chunk: unknown) => {
    output += fixtureString(String(chunk));
    if (answer === undefined || answered || !/: (?:\S*)$/u.test(output)) return;
    answered = true;
    child.stdin?.write(`${answer}\r`);
  };
  child.stdout?.on("data", receive);
  child.stderr?.on("data", receive);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      child.stdin?.destroy();
      resolve({ code, output });
    });
  });
}

void test(
  "the user adds accounts and gives one repository its own account",
  needsTerminal,
  async (t) => {
    const f = await setup(t);
    for (const name of ["Work", "Home"] as const) {
      const added = await f.type(f.elsewhere, ["accounts", "add", name], keys[name]);
      assert.equal(added.code, 0, added.output);
      assert.match(added.output, new RegExp(`workspace: ${name} workspace`, "u"));
      assert.equal(added.output.includes(keys[name]), false);
    }
    // The first account is the default; the second one changes nothing until the user selects it.
    assert.deepEqual(await f.activeKey(f.repository), { name: "Work", key: keys.Work });

    const selected = await f.type(f.repository, ["accounts", "use", "Home", "--project"], "yes");
    assert.equal(selected.code, 0, selected.output);
    assert.deepEqual(await f.activeKey(f.repository), { name: "Home", key: keys.Home });
    assert.deepEqual(await f.activeKey(f.elsewhere), { name: "Work", key: keys.Work });

    f.git(f.repository, "commit", "-q", "--allow-empty", "-m", "fixture");
    const worktree = join(f.root, "worktree");
    f.git(f.repository, "worktree", "add", "-q", worktree);
    assert.deepEqual(await f.activeKey(worktree), { name: "Home", key: keys.Home });

    const active = await f.run(worktree, ["accounts"]);
    assert.match(active.output, /account: Home/u);
    assert.match(active.output, /selectedBy: project/u);
    assert.equal(active.output.includes("Work"), false);

    const declined = await f.type(f.repository, ["accounts", "reset"], "no");
    assert.equal(declined.code, 1, declined.output);
    assert.deepEqual(await f.activeKey(f.repository), { name: "Home", key: keys.Home });
    const reset = await f.type(f.repository, ["accounts", "reset"], "yes");
    assert.equal(reset.code, 0, reset.output);
    assert.deepEqual(await f.activeKey(f.repository), { name: "Work", key: keys.Work });

    const changed = await f.type(f.elsewhere, ["accounts", "use", "home"], "yes");
    assert.equal(changed.code, 0, changed.output);
    assert.deepEqual(await f.activeKey(f.elsewhere), { name: "Home", key: keys.Home });
  },
);

void test(
  "a refused key saves nothing and a removed account is not replaced by another",
  needsTerminal,
  async (t) => {
    const f = await setup(t);
    const refused = await f.type(f.elsewhere, ["accounts", "add", "Bad"], "synthetic-bad-key");
    assert.equal(refused.code, 1, refused.output);
    assert.match((await f.run(f.elsewhere, ["accounts"])).output, /account: none/u);

    await f.type(f.elsewhere, ["accounts", "add", "Work"], keys.Work);
    await f.type(f.elsewhere, ["accounts", "add", "Home"], keys.Home);
    await f.type(f.repository, ["accounts", "use", "Home", "--project"], "yes");
    const removed = await f.type(f.elsewhere, ["accounts", "remove", "Home"], "yes");
    assert.equal(removed.code, 0, removed.output);

    const orphan = await f.run(f.repository, ["accounts"]);
    assert.equal(orphan.code, 1);
    assert.match(orphan.output, /was removed, and no other account is used instead/u);
    const request = await f.run(f.repository, ["issues", "list", "--all-projects"]);
    assert.equal(request.code, 1);
    assert.doesNotMatch(request.output, /Work/u);
    assert.deepEqual(await f.activeKey(f.elsewhere), { name: "Work", key: keys.Work });

    // A new account does not take the place of a removed default while the user has others.
    await f.type(f.elsewhere, ["accounts", "add", "Home"], keys.Home);
    await f.type(f.elsewhere, ["accounts", "remove", "Work"], "yes");
    await f.type(f.elsewhere, ["accounts", "add", "Work"], keys.Work);
    assert.match((await f.run(f.elsewhere, ["accounts"])).output, /account: none/u);
  },
);

void test("a worktree without its repository is refused, not given the default account", async (t) => {
  const f = await setup(t);
  const worktree = join(f.root, "orphan");
  await mkdir(worktree);
  await writeFile(
    join(worktree, ".git"),
    `gitdir: ${join(f.root, "gone", ".git", "worktrees", "x")}\n`,
  );
  const { code, output } = await f.run(worktree, ["accounts"]);
  assert.equal(code, 2, output);
  assert.match(output, /belongs to a repository that does not exist/u);
});

const CHANGES = [
  ["accounts", "add", "Other"],
  ["accounts", "list"],
  ["accounts", "use", "Home"],
  ["accounts", "use", "Home", "--project"],
  ["accounts", "reset"],
  ["accounts", "rename", "Work", "Other"],
  ["accounts", "remove", "Work"],
  ["auth", "list", "--json"],
  ["auth", "login", "--json"],
  ["auth", "import", "--json"],
  ["auth", "logout", "--json"],
];

void test(
  "an agent cannot change the account, with or without a terminal",
  needsTerminal,
  async (t) => {
    const f = await setup(t);
    await f.type(f.elsewhere, ["accounts", "add", "Work"], keys.Work);
    await f.type(f.elsewhere, ["accounts", "add", "Home"], keys.Home);
    for (const args of CHANGES) {
      const result = await f.run(f.repository, args);
      assert.equal(result.code, 1, args.join(" "));
      assert.match(result.output, /Only the user can change Linear accounts/u, args.join(" "));
    }
    for (const marker of ["AI_AGENT", "PI_CODING_AGENT", "CLAUDECODE", "CODEX_THREAD_ID"]) {
      const result = await f.type(f.repository, ["accounts", "use", "Home"], "yes", {
        [marker]: "1",
      });
      assert.equal(result.code, 1, marker);
      assert.match(result.output, /Only the user can change Linear accounts/u, marker);
    }
    assert.deepEqual(await f.activeKey(f.repository), { name: "Work", key: keys.Work });
  },
);

void test("the help for agents names no way to change the account outside the user's command", async (t) => {
  const f = await setup(t);
  for (const args of [["--help"], ["accounts", "--help"], ["auth", "--help"]]) {
    const { output } = await f.run(f.elsewhere, args);
    assert.doesNotMatch(output, /LINEAR_AXI_(?:CONNECTION|AUTH_FILE|HOST)/u, args.join(" "));
  }
});
