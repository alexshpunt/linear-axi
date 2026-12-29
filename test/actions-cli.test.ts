// Each action of the CLI, as a real process against a Linear that keeps what is saved.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  COMMENT_ID,
  DOCUMENT_ID,
  ISSUE_ID,
  linearWorkspace,
  PROJECT_ID,
  TEXT,
} from "./fixtures/linear-workspace.ts";

async function setup(t: TestContext) {
  const linear = await linearWorkspace(t);
  const ok = async (...args: string[]) => {
    const { code, output } = await linear.run(args);
    assert.equal(code, 0, output);
    return output;
  };
  const refused = async (...args: string[]) => {
    const { code, output } = await linear.run(args);
    assert.notEqual(code, 0, output);
    return output;
  };
  return { ...linear, ok, refused };
}

const TEXTS = [
  { group: "issues", kind: "issue", id: ISSUE_ID, field: "description", flag: "--description" },
  { group: "projects", kind: "project", id: PROJECT_ID, field: "content", flag: "--description" },
  { group: "documents", kind: "document", id: DOCUMENT_ID, field: "content", flag: "--content" },
] as const;

void test("issues: find, read, create and change", async (t) => {
  const { ok, find } = await setup(t);
  assert.match(await ok("issues", "list", "--all-projects"), /Fix login/u);
  assert.match(await ok("issues", "view", "ENG-1", "--full"), /Ship the first version/u);

  assert.match(
    await ok(
      "issues",
      "create",
      "--title",
      "New task",
      "--team",
      "ENG",
      "--project",
      "Roadmap",
      "--description",
      "Text",
    ),
    /ENG-2/u,
  );
  assert.equal(find("issue", "ENG-2")?.title, "New task");
  assert.equal(find("issue", "ENG-2")?.description, "Text");

  await ok("issues", "update", "--id", "ENG-1", "--state", "Done", "--title", "Fixed");
  assert.equal(find("issue", "ENG-1")?.title, "Fixed");
  assert.deepEqual(find("issue", "ENG-1")?.state, {
    id: "state-done",
    name: "Done",
    type: "completed",
  });
});

void test("issues: a new issue gets its delegate and its relations", async (t) => {
  const { ok, find, relations } = await setup(t);
  const fields = ["--title", "Second", "--team", "ENG", "--project", "Roadmap"];
  await ok("issues", "create", ...fields, "--delegate", "Fixture", "--blockedBy", "ENG-1");
  const created = find("issue", "ENG-2");
  assert.equal(created?.delegateId, "user-1");
  assert.deepEqual(
    relations.map(({ type, issueId, relatedIssueId }) => ({ type, issueId, relatedIssueId })),
    [{ type: "blocks", issueId: ISSUE_ID, relatedIssueId: created?.id }],
  );

  await ok("issues", "update", "--id", "ENG-2", "--relatedTo", "ENG-1");
  assert.deepEqual(relations.at(-1)?.type, "related");
});

void test("issues: a view shows the relations of the issue from both sides", async (t) => {
  const { ok, relations, save } = await setup(t);
  const second = "99999999-9999-4999-8999-999999999999";
  save("issue", second, { title: "Second" });
  assert.doesNotMatch(
    await ok("issues", "view", "ENG-2"),
    /blockedBy|blocks|relatedTo|duplicateOf/u,
  );

  relations.push({ id: "r1", type: "blocks", issueId: ISSUE_ID, relatedIssueId: second });
  for (const full of [[], ["--full"]]) {
    const blocked = await ok("issues", "view", "ENG-2", ...full);
    assert.match(blocked, /blockedBy\[1\]\{id,title\}:\n\s+ENG-1,Fix login/u);
    const blocking = await ok("issues", "view", "ENG-1", ...full);
    assert.match(blocking, /blocks\[1\]\{id,title\}:\n\s+ENG-2,Second/u);
  }

  relations.push({ id: "r2", type: "related", issueId: ISSUE_ID, relatedIssueId: second });
  relations.push({ id: "r3", type: "duplicate", issueId: second, relatedIssueId: ISSUE_ID });
  const all = await ok("issues", "view", "ENG-2");
  assert.match(all, /relatedTo\[1\]\{id,title\}:\n\s+ENG-1,Fix login/u);
  assert.match(all, /duplicateOf:\n\s+id: ENG-1\n\s+title: Fix login/u);
});

void test("issues: a save that names a relation answers with the saved relations", async (t) => {
  const { ok } = await setup(t);
  const shown = /blockedBy\[1\]\{id,title\}:\n\s+ENG-1,Fix login/u;
  const fields = ["--title", "Second", "--team", "ENG", "--project", "Roadmap"];
  assert.match(await ok("issues", "create", ...fields, "--blockedBy", "ENG-1"), shown);

  const update = ["issues", "update", "--id", "ENG-2"];
  // The relation is there already, so nothing is written, and the answer still shows it.
  assert.match(await ok(...update, "--title", "Renamed", "--blockedBy", "ENG-1"), shown);
  assert.doesNotMatch(await ok(...update, "--title", "Again"), /blockedBy/u);
  assert.doesNotMatch(await ok(...update, "--removeBlockedBy", "ENG-1"), /blockedBy/u);
  assert.doesNotMatch(await ok("issues", "view", "ENG-2"), /blockedBy/u);
});

void test("a flag that the command does not know is refused and nothing is saved", async (t) => {
  const { refused, find, store } = await setup(t);
  const commands = [
    ["issues", "view", "ENG-1"],
    ["issues", "create", "--title", "Second", "--team", "ENG", "--project", "Roadmap"],
    ["issues", "update", "--id", "ENG-1", "--title", "Changed"],
    ["projects", "create", "--name", "Second", "--team", "ENG"],
    ["projects", "update", "--id", PROJECT_ID, "--name", "Changed"],
    ["documents", "create", "--title", "Second", "--project", "Roadmap"],
    ["documents", "update", "--id", DOCUMENT_ID, "--title", "Changed"],
    ["labels", "create", "--name", "Second", "--team", "ENG"],
    ["comments", "create", "--issue", "ENG-1", "--body", "Second"],
    ["comments", "update", "--id", COMMENT_ID, "--body", "Changed"],
  ];
  for (const command of commands)
    assert.match(await refused(...command, "--asignee", "me"), /unknown flag: --asignee/u);
  assert.equal(find("issue", "ENG-1")?.title, "Fix login");
  for (const saved of Object.values(store)) assert.equal(saved.size, 1);
});

void test("projects: find, read, create and change", async (t) => {
  const { ok, find, store } = await setup(t);
  assert.match(await ok("projects", "list"), /Roadmap/u);
  assert.match(await ok("projects", "view", PROJECT_ID, "--full"), /Ship the first version/u);

  await ok("projects", "create", "--name", "Second", "--team", "ENG");
  assert.equal([...store.project.values()].at(-1)?.name, "Second");

  await ok("projects", "update", "--id", PROJECT_ID, "--summary", "New summary");
  assert.equal(find("project", PROJECT_ID)?.description, "New summary");
  assert.equal(find("project", PROJECT_ID)?.content, TEXT);
});

void test("documents: find, read, create and change", async (t) => {
  const { ok, find, store } = await setup(t);
  assert.match(await ok("documents", "list", "--all-projects"), /Spec/u);
  assert.match(await ok("documents", "view", DOCUMENT_ID, "--full"), /Ship the first version/u);

  await ok("documents", "create", "--title", "Notes", "--project", "Roadmap", "--content", "Text");
  const created = [...store.document.values()].at(-1);
  assert.equal(created?.title, "Notes");
  assert.equal(created?.content, "Text");

  await ok("documents", "update", "--id", DOCUMENT_ID, "--title", "Final spec");
  assert.equal(find("document", DOCUMENT_ID)?.title, "Final spec");
  assert.equal(find("document", DOCUMENT_ID)?.content, TEXT);
});

void test("labels: a new label goes into the group of its team, once", async (t) => {
  const { ok, refused, store } = await setup(t);
  const command = ["labels", "create", "--name", "Billing", "--team", "ENG", "--parent", "Area"];
  await ok(...command);
  const created = [...store.issueLabel.values()].at(-1);
  assert.partialDeepStrictEqual(created, {
    name: "Billing",
    team: { key: "ENG" },
    parent: { name: "Area" },
  });
  assert.match(await ok("labels", "list", "--team", "ENG"), /Billing,Area/u);

  assert.match(await refused(...command), new RegExp(String(created?.id), "u"));
  const other = ["labels", "create", "--name", "Search"];
  assert.match(await refused(...other, "--team", "NOPE"), /team not found: NOPE/u);
  assert.match(await refused(...other, "--team", "ENG", "--parent", "Billing"), /group not found/u);
  await refused("labels", "create", "--team", "ENG");
  assert.equal(store.issueLabel.size, 2);
});

void test("comments: find, read, create and change", async (t) => {
  const { ok, find, store } = await setup(t);
  assert.match(await ok("comments", "list", "--issue", "ENG-1"), /First comment/u);

  await ok("comments", "create", "--issue", "ENG-1", "--body", "Second comment");
  assert.equal([...store.comment.values()].at(-1)?.body, "Second comment");

  await ok("comments", "update", "--id", COMMENT_ID, "--body", "Corrected comment");
  assert.equal(find("comment", COMMENT_ID)?.body, "Corrected comment");
});

for (const { group, kind, id, field, flag } of TEXTS) {
  void test(`${group}: a part of the text changes and the rest stays`, async (t) => {
    const { ok, refused, find } = await setup(t);
    await ok(group, "update", "--id", id, "--old", "first version", "--new", "second version");
    assert.equal(find(kind, id)?.[field], TEXT.replace("first version", "second version"));
    await refused(group, "update", "--id", id, "--old", "not in the text", "--new", "x");
    assert.equal(find(kind, id)?.[field], TEXT.replace("first version", "second version"));
  });

  void test(`${group}: a complete text replaces only the version that was read`, async (t) => {
    const { ok, refused, find, save } = await setup(t);
    const read = await ok(group, "view", id, "--full");
    const version = /textVersion: "?([0-9a-f]{12})/u.exec(read)?.[1] ?? "";
    const update = [group, "update", "--id", id, flag, "New text"];
    assert.match(await refused(...update), /--text-version is required/u);

    const theirs = `${TEXT}\n\nAdded by a colleague.`;
    save(kind, id, { [field]: theirs });
    assert.match(await refused(...update, "--text-version", version), /changed after you read it/u);
    assert.equal(find(kind, id)?.[field], theirs);

    save(kind, id, { [field]: "" });
    assert.match(await refused(...update, "--text-version", version), /changed after you read it/u);
    assert.equal(find(kind, id)?.[field], "");

    save(kind, id, { [field]: TEXT });
    await ok(...update, "--text-version", version);
    assert.equal(find(kind, id)?.[field], "New text");
  });
}

for (const { group, kind, id, field, flag } of TEXTS)
  void test(`${group}: a text with a file link and a hint keeps both without a signature`, async (t) => {
    const { ok, find, save } = await setup(t);
    const text = `${TEXT}\n\n[report](https://uploads.linear.app/a/b) and use \`get_document\``;
    save(kind, id, { [field]: text });
    await ok(group, "update", "--id", id, "--old", "first version", "--new", "second version");
    const edited = text.replace("first version", "second version");
    assert.equal(find(kind, id)?.[field], edited);

    const read = await ok(group, "view", id, "--full");
    assert.match(read, /\?signature=temporary/u);
    const version = /textVersion: "?([0-9a-f]{12})/u.exec(read)?.[1] ?? "";
    const next = `${edited}\n\nEnd.`;
    await ok(group, "update", "--id", id, flag, next, "--text-version", version);
    assert.equal(find(kind, id)?.[field], next);
    // The text as it was read differs from the saved one only by the signature.
    const again = /textVersion: "?([0-9a-f]{12})/u.exec(await ok(group, "view", id, "--full"))?.[1];
    const shown = next.replace("app/a/b", "app/a/b?signature=other");
    await ok(group, "update", "--id", id, flag, shown, "--text-version", String(again));
    assert.equal(find(kind, id)?.[field], next);
  });

void test("a flag that has no effect in this combination is refused", async (t) => {
  const { refused, find } = await setup(t);
  const part = ["--old", "first version", "--new", "second version"];
  assert.match(
    await refused("issues", "update", "--id", "ENG-1", ...part, "--text-version", "0123456789ab"),
    /--text-version/u,
  );
  assert.match(
    await refused("issues", "update", "--id", "ENG-1", ...part, "--old", "Goal", "--new", "Aim"),
    /--old can be given only once/u,
  );
  assert.equal(find("issue", "ENG-1")?.description, TEXT);
  const title = ["--title", "Changed", "--text-version", "0123456789ab"];
  assert.match(
    await refused("issues", "update", "--id", "ENG-1", ...title),
    /--text-version needs a complete description/u,
  );
  assert.equal(find("issue", "ENG-1")?.title, "Fix login");
  assert.match(
    await refused("comments", "update", "--id", COMMENT_ID, "--issue", "ENG-1", "--body", "New"),
    /unknown flag: --issue/u,
  );
  assert.equal(find("comment", COMMENT_ID)?.body, "First comment");
});

void test("an edit that arrives between the read and the save of an issue is kept", async (t) => {
  const { ok, refused, find, save, on } = await setup(t);
  const theirs = TEXT.replace("Ship the first version", "Do not ship");
  on.before.set("UpdateIssue", () => save("issue", ISSUE_ID, { description: theirs }));
  const version = /textVersion: "?([0-9a-f]{12})/u.exec(
    await ok("issues", "view", "ENG-1", "--full"),
  )?.[1];
  const update = ["issues", "update", "--id", "ENG-1"];
  const part = await refused(...update, "--old", "first version", "--new", "second version");
  assert.match(part, /nothing was saved/u);
  save("issue", ISSUE_ID, { description: TEXT });
  await refused(...update, "--description", "New text", "--text-version", String(version));
  assert.equal(find("issue", ISSUE_ID)?.description, theirs);
});

void test("assets: a local file is uploaded and attached to the issue", async (t) => {
  const { ok, directory, files } = await setup(t);
  await writeFile(join(directory, "proof.txt"), "proof");
  const output = await ok(
    "assets",
    "upload",
    "--workspace",
    "acme",
    "--file",
    "proof.txt",
    "--issue",
    "ENG-1",
  );
  assert.match(output, /upload: applied/u);
  assert.match(output, /effect: applied/u);
  assert.equal(files[0]?.bytes.toString(), "proof");
  // The storage host must not receive the Linear key.
  assert.equal(files[0]?.authorization, undefined);
});

void test("api graphql: a raw mutation reaches Linear with its variables", async (t) => {
  const { ok, directory } = await setup(t);
  const input = { commentId: COMMENT_ID, emoji: "thumbsup" };
  const query =
    "mutation FixtureReaction($input: ReactionCreateInput!) { reactionCreate(input: $input) { success } }";
  const file = join(directory, "request.json");
  await writeFile(file, JSON.stringify({ query, variables: { input } }), { mode: 0o600 });
  const output = await ok("api", "graphql", "--workspace", "acme", "--input-file", file);
  assert.deepEqual(JSON.parse(output).graphql.data.reactionCreate, { success: true, input });
});

void test("one rate limit stops every process until the cooldown ends", async (t) => {
  const { run, on, operations } = await setup(t);
  on.limited = true;
  const first = await run(["issues", "list", "--all-projects"]);
  assert.equal(first.code, 1);
  assert.match(first.output, /RATE_LIMITED|rate limit/iu);
  // Linear would answer again now, but the two processes must not ask it.
  on.limited = false;
  operations.length = 0;
  const later = await Promise.all([
    run(["issues", "list", "--all-projects"]),
    run(["comments", "create", "--issue", "ENG-1", "--body", "Too early"]),
  ]);
  for (const { code, output } of later) {
    assert.equal(code, 1, output);
    assert.match(output, /RATE_LIMITED|rate limit/iu);
  }
  assert.deepEqual(operations, []);
});
