import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { LinearStorageClient, MAX_ASSET_BYTES, privateAssetUrl } from "../src/storage.ts";
import type { LinearAppTokenProvider } from "../src/app-token.ts";

const asset = "https://uploads.linear.app/workspace/asset/proof.zip";
const signed = "https://storage.example.org/upload?signature=private-signature";
const bytes = Buffer.from([0x50, 0x4b, 3, 4, 0, 255, 0, 13, 10]);
const sha256 = createHash("sha256").update(bytes).digest("hex");
async function fixture(execute: (cwd: string) => Promise<void>) {
  await mkdir(".tmp", { recursive: true });
  const cwd = await mkdtemp(path.resolve(".tmp/storage-"));
  try {
    await writeFile(path.join(cwd, "proof.zip"), bytes);
    await execute(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
function client(
  options: {
    workspace?: string;
    put?: "lost" | "redirect";
    attachment?: "denied" | "malformed";
    reservationDenied?: boolean;
    afterPut?: () => void;
    body?: Uint8Array;
  } = {},
) {
  const calls: Array<{ url: string; init?: RequestInit; query?: string; variables?: any }> = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    const request = init?.method === "POST" ? JSON.parse(init.body as string) : {};
    calls.push({ url: String(url), init, ...request });
    const response = (data) => new Response(JSON.stringify({ data }));
    if (request.query?.startsWith("query StorageScope"))
      return response({
        organization: { urlKey: options.workspace ?? "example" },
        issue: {
          id: "issue-uuid",
          identifier: "ENG-12",
          url: "https://linear.app/example/issue/ENG-12/proof",
        },
      });
    if (request.query?.startsWith("mutation Upload")) {
      if (options.reservationDenied)
        return new Response(
          JSON.stringify({
            errors: [{ message: "fixture-secret", extensions: { code: "FORBIDDEN" } }],
          }),
          { status: 400 },
        );
      return response({
        fileUpload: {
          success: true,
          uploadFile: {
            uploadUrl: signed,
            assetUrl: asset,
            headers: [{ key: "x-upload-token", value: "upload-only" }],
          },
        },
      });
    }
    if (init?.method === "PUT") {
      assert.equal(String(url), signed);
      assert.deepEqual(Buffer.from(init.body as Uint8Array), bytes);
      options.afterPut?.();
      if (options.put === "lost") throw new Error("fixture-secret private-signature");
      return new Response(null, { status: options.put === "redirect" ? 302 : 200 });
    }
    if (request.query?.startsWith("mutation Attach")) {
      if (options.attachment === "denied") return new Response("fixture-secret", { status: 403 });
      return response({
        attachmentCreate: {
          success: true,
          attachment: {
            ...(options.attachment === "malformed" ? {} : { id: "attachment-uuid" }),
            url: asset,
          },
        },
      });
    }
    if (String(url) === asset) return new Response(Uint8Array.from(options.body ?? bytes));
    throw new Error("Unexpected fixture request");
  };
  const instance = new LinearStorageClient({
    fetchImpl,
    tokenProvider: { getToken: async () => "fixture-secret" } as unknown as LinearAppTokenProvider,
  });
  return { instance, calls };
}

test("upload preserves exact bytes and uses only signed PUT headers, without implicit attachment", async () =>
  fixture(async (cwd) => {
    const { instance, calls } = client();
    const result = await instance.upload({ cwd, file: "proof.zip", workspace: "example" });
    assert.deepEqual(result, {
      workspace: "example",
      filename: "proof.zip",
      size: bytes.length,
      sha256,
      assetUrl: asset,
      upload: "applied",
    });
    assert.equal(calls.length, 3);
    assert.match(calls[1].query!, /makePublic: false/);
    const headers = new Headers(calls[2].init?.headers);
    assert.equal(headers.get("authorization"), null);
    assert.equal(headers.get("x-upload-token"), "upload-only");
    assert.equal(calls[2].init?.redirect, "error");
    assert.ok(!JSON.stringify(result).includes("private-signature"));
  }));

test("HTTP 400 GraphQL permission errors remain explicit and never reach PUT", async () =>
  fixture(async (cwd) => {
    const { instance, calls } = client({ reservationDenied: true });
    const result = await instance.upload({
      cwd,
      file: "proof.zip",
      workspace: "example",
      issue: "ENG-12",
    });
    assert.equal(result.upload, "not-applied");
    assert.equal(result.error, "LINEAR_PERMISSION_DENIED");
    assert.equal(result.assetUrl, undefined);
    assert.equal(result.attachment, undefined);
    assert.equal(calls.length, 2);
    assert.ok(!JSON.stringify(result).includes("fixture-secret"));
  }));
test("explicit issue attachment uses its verified UUID and preserves the uploaded URL", async () =>
  fixture(async (cwd) => {
    const { instance, calls } = client();
    const result = await instance.upload({
      cwd,
      file: "proof.zip",
      workspace: "example",
      issue: "ENG-12",
      title: "Test ZIP",
    });
    assert.deepEqual(calls[3].variables, {
      input: { issueId: "issue-uuid", title: "Test ZIP", url: asset },
    });
    assert.deepEqual(result.attachment, { id: "attachment-uuid", effect: "applied", url: asset });
  }));

test("permission failure attaching cannot hide the completed upload", async () =>
  fixture(async (cwd) => {
    const { instance, calls } = client({ attachment: "denied" });
    const result = await instance.upload({
      cwd,
      file: "proof.zip",
      workspace: "example",
      issue: "ENG-12",
    });
    assert.equal(result.upload, "applied");
    assert.equal(result.assetUrl, asset);
    assert.deepEqual(result.attachment, {
      effect: "not-applied",
      error: "LINEAR_PERMISSION_DENIED",
    });
    assert.equal(calls.length, 4);
    assert.ok(!JSON.stringify(result).includes("fixture-secret"));
  }));

test("malformed acknowledged attachment stays unknown, never a clean rejection", async () =>
  fixture(async (cwd) => {
    const { instance } = client({ attachment: "malformed" });
    const result = await instance.upload({
      cwd,
      file: "proof.zip",
      workspace: "example",
      issue: "ENG-12",
    });
    assert.equal(result.upload, "applied");
    assert.equal(result.attachment?.effect, "unknown");
  }));

for (const put of ["lost", "redirect"] as const) {
  test(`uncertain PUT (${put}) is not replayed or followed by attachment`, async () =>
    fixture(async (cwd) => {
      const { instance, calls } = client({ put });
      const result = await instance.upload({
        cwd,
        file: "proof.zip",
        workspace: "example",
        issue: "ENG-12",
      });
      assert.equal(result.upload, "unknown");
      assert.equal(result.assetUrl, asset);
      assert.equal(result.attachment, undefined);
      assert.equal(result.error, "LINEAR_UPLOAD_PUT_FAILED");
      assert.equal(calls.length, 3);
      assert.ok(!JSON.stringify(result).includes("private-signature"));
    }));
}

test("wrong workspace rejects before any storage mutation", async () =>
  fixture(async (cwd) => {
    const { instance, calls } = client({ workspace: "other" });
    await assert.rejects(
      () => instance.upload({ cwd, file: "proof.zip", workspace: "example" }),
      /LINEAR_IDENTITY_MISMATCH/,
    );
    assert.equal(calls.length, 1);
  }));

test("large local file refuses before native authorization or upload", async () =>
  fixture(async (cwd) => {
    await truncate(path.join(cwd, "proof.zip"), MAX_ASSET_BYTES + 1);
    const { instance, calls } = client();
    await assert.rejects(
      () => instance.upload({ cwd, file: "proof.zip", workspace: "example" }),
      /LINEAR_FILE_UNSUPPORTED_OR_TOO_LARGE/,
    );
    assert.equal(calls.length, 0);
  }));

test("cancellation before upload has no network effect", async () =>
  fixture(async (cwd) => {
    const { instance, calls } = client();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(() =>
      instance.upload({ cwd, file: "proof.zip", workspace: "example", signal: controller.signal }),
    );
    assert.equal(calls.length, 0);
  }));

test("cancellation after PUT preserves the completed upload separately", async () =>
  fixture(async (cwd) => {
    const controller = new AbortController();
    const { instance, calls } = client({ afterPut: () => controller.abort() });
    const result = await instance.upload({
      cwd,
      file: "proof.zip",
      workspace: "example",
      issue: "ENG-12",
      signal: controller.signal,
    });
    assert.equal(result.upload, "applied");
    assert.equal(result.assetUrl, asset);
    assert.notEqual(result.attachment?.effect, "applied");
    assert.equal(calls.length, 3);
  }));

test("private authorized download preserves original bytes and does not overwrite a local file", async () =>
  fixture(async (cwd) => {
    const { instance, calls } = client();
    const output = path.join(cwd, "download.zip");
    assert.deepEqual(await instance.download({ workspace: "example", url: asset, output }), {
      size: bytes.length,
      sha256,
    });
    assert.deepEqual(await readFile(output), bytes);
    assert.equal(new Headers(calls[1].init?.headers).get("authorization"), "Bearer fixture-secret");
    assert.equal(calls[1].init?.redirect, "error");
    await assert.rejects(() => instance.download({ workspace: "example", url: asset, output }));
    assert.deepEqual(await readFile(output), bytes);
  }));

for (const url of [
  "https://example.org/file",
  "http://uploads.linear.app/file",
  "https://user:secret@uploads.linear.app/file",
  "https://uploads.linear.app/file?token=secret",
]) {
  test(`private reader refuses credential forwarding to ${url}`, () =>
    assert.throws(() => privateAssetUrl(url), /LINEAR_INVALID_ASSET_URL/));
}
