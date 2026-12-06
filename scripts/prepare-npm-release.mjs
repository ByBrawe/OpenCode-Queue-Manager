import { readFile, writeFile, appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { parseStableVersion, inspectPublishedVersions, releaseVersionForHistory } from "../src/release/version.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", timeout: 10000 });

// A successful publish may create a child commit that only synchronizes
// version and releaseCommit. Do not publish the same source again from it.
function isPublishedSyncCommit(manifest, latest, sha) {
  if (!latest || manifest.version !== latest.version ||
      manifest.releaseCommit !== latest.releaseCommit ||
      !/^[\da-f]{40}$/i.test(latest.releaseCommit || "")) return false;
  // The manual publish workflow checks out two commits. Missing ancestry is
  // an error, not permission to publish a potentially duplicated package.
  const parent = git("rev-parse", "HEAD^").trim();
  if (parent !== latest.releaseCommit) return false;
  if (git("diff", "--no-renames", "--name-only", "-z", parent, sha) !== "package.json\0") return false;
  const previous = JSON.parse(git("show", parent + ":package.json"));
  const withoutReleaseMetadata = ({ version, releaseCommit, ...rest }) => rest;
  return isDeepStrictEqual(withoutReleaseMetadata(previous), withoutReleaseMetadata(manifest));
}

async function main() {
  const manifestPath = resolve("package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.name !== "@bybrawe/opencode-queue-manager") {
    throw new Error("Unexpected package name. Refusing to publish.");
  }
  if (process.env.GITHUB_REPOSITORY !== "ByBrawe/OpenCode-Queue-Manager") {
    throw new Error("Release is only permitted in the canonical GitHub repository.");
  }
  const sha = process.env.GITHUB_SHA;
  if (!sha || !/^[\da-f]{40}$/i.test(sha) || git("rev-parse", "HEAD").trim() !== sha) {
    throw new Error("Release checkout does not match GITHUB_SHA.");
  }
  parseStableVersion(manifest.version);
  const endpoint = "https://registry.npmjs.org/" + encodeURIComponent(manifest.name);
  const response = await fetch(endpoint, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok && response.status !== 404) {
    throw new Error("Cannot check npm registry (" + response.status + "); not publishing.");
  }
  const history = response.status === 404 ? null : inspectPublishedVersions(await response.json(), manifest.name);
  const next = releaseVersionForHistory(manifest.version, history, sha);
  const output = process.env.GITHUB_OUTPUT;
  // Sync-only children can refer to any published version, even when a
  // maintainer moved latest to another version after the publication.
  const synced = history?.published.find(item => item.version === manifest.version && item.releaseCommit === manifest.releaseCommit);
  if (next === null || isPublishedSyncCommit(manifest, synced, sha)) {
    console.log("Commit already published on npm. Skipping duplicate release.");
    if (output) await appendFile(output, "publish=false\n");
    return;
  }
  manifest.version = next;
  manifest.releaseCommit = sha;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log("Prepared " + manifest.name + "@" + next + " from Git commit " + sha);
  if (output) await appendFile(output, "publish=true\nversion=" + next + "\n");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
