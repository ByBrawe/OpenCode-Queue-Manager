// Build with OpenCode's official V2 GUI preset, rather than copying source
// CommonJS verbatim. This catches unsupported GUI imports at publish time.
import { lstat, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = new URL("../dist/gui-experimental.cjs", import.meta.url);
// A checked-in or offline recovery bundle must never satisfy a new build.
// Only remove the expected file; do not recursively delete a directory.
await rm(output, { force: true });
try {
  await build({ root });
  const info = await lstat(output);
  if (!info.isFile() || info.size === 0) {
    throw new Error("Official GUI build did not produce a nonempty regular bundle.");
  }
} catch (error) {
  // A failed build may have left a partial bundle. Do not package it later.
  await rm(output, { force: true }).catch(() => undefined);
  throw error;
}
console.log("Built dist/gui-experimental.cjs with @opencode/plugin/gui/vite");
