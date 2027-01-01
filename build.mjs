import { mkdir, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("./", import.meta.url));
const dist = path.join(root, "dist");
const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
/**
 * Circus runs the package without an install, so there it brings its dependencies. Some of them use
 * `require`, and one shows the name of the program from `process.argv`.
 */
const COMPLETE = {
  external: ["#axi-package"],
  banner: {
    js: 'import{createRequire as __cr}from"node:module";const require=__cr(import.meta.url);process.argv[1]="circus linear";',
  },
};
const scratch = await mkdtemp(path.join(root, ".tmp-axi-build-"));

try {
  // Bundle private source aliases and development packages, so that the installed package needs
  // only its runtime dependencies.
  await build({
    absWorkingDir: root,
    entryPoints: {
      bin: "src/bin.ts",
      worker: "src/worker.ts",
      "usage-log": "src/usage-log.ts",
      testing: "test/testing.ts",
      "testing-network": "test/fixtures/app-renewal-network.mjs",
    },
    outdir: scratch,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    ...(process.env.CIRCUS_NAMES === "1"
      ? COMPLETE
      : { external: ["#axi-package", ...Object.keys(manifest.dependencies)] }),
  });
  await mkdir(dist, { recursive: true });
  for (const entry of await readdir(scratch)) {
    await rename(path.join(scratch, entry), path.join(dist, entry));
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
