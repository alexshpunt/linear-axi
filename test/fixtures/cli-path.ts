import { fileURLToPath } from "node:url";

const built = import.meta.url.endsWith("/dist/testing.js");

/** The CLI that the fixtures start: the source here, the built file in an installed package. */
export const CLI_URL = new URL(built ? "./bin.js" : "../../src/bin.ts", import.meta.url).href;
export const CLI_PATH = fileURLToPath(CLI_URL);
