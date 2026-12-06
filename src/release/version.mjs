// Pure version selection for unattended npm releases.
// Only stable numeric semver is supported intentionally: unexpected registry data stops publishing.
export function parseStableVersion(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) {
    throw new Error("Expected stable semver X.Y.Z, got: " + String(value));
  }
  const parts = value.split(".").map(Number);
  if (parts.some((part) => !Number.isSafeInteger(part))) {
    throw new Error("Semver component exceeds safe integer limit: " + value);
  }
  return parts;
}

export function compareStableVersions(first, second) {
  const a = parseStableVersion(first);
  const b = parseStableVersion(second);
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

export function nextReleaseVersion(sourceVersion, publishedVersion) {
  parseStableVersion(sourceVersion);
  if (publishedVersion == null) return sourceVersion;
  if (compareStableVersions(sourceVersion, publishedVersion) > 0) return sourceVersion;
  const parts = parseStableVersion(publishedVersion);
  if (parts[2] === Number.MAX_SAFE_INTEGER) throw new Error("Patch number overflow");
  return parts[0] + "." + parts[1] + "." + (parts[2] + 1);
}

export function releaseVersionForCommit(sourceVersion, latest, commitSha) {
  if (!commitSha || !/^[\da-f]{40}$/i.test(commitSha)) {
    throw new Error("A full 40-character GitHub commit SHA is required");
  }
  if (latest && (latest.releaseCommit === commitSha || latest.gitHead === commitSha)) {
    return null; // Workflow rerun: this Git commit already exists on npm.
  }
  return nextReleaseVersion(sourceVersion, latest?.version ?? null);
}

// Do not infer package history from a movable dist-tag. npm's full
// packument includes the immutable version keys and per-version manifests.
export function inspectPublishedVersions(packument, packageName) {
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!object(packument) || packument.name !== packageName || !object(packument.versions)) {
    throw new Error("Unexpected package history returned by npm registry.");
  }
  const versions = Object.entries(packument.versions);
  if (versions.length === 0) throw new Error("Registry package history is empty.");
  const stable = [];
  for (const [version, manifest] of versions) {
    if (!object(manifest) || manifest.name !== packageName || manifest.version !== version) {
      throw new Error("Invalid per-version npm metadata: " + version);
    }
    // Prereleases/build metadata still participate in commit deduplication,
    // but do not establish the next stable release number.
    if (/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
      parseStableVersion(version);
      stable.push(manifest);
    } else if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version)) {
      throw new Error("Unexpected npm version key: " + version);
    }
  }
  // A stable release must not silently replace a prerelease latest channel
  // or repair a missing/broken dist-tag. A maintainer can inspect npm first.
  const tag = object(packument["dist-tags"]) ? packument["dist-tags"].latest : undefined;
  if (typeof tag !== "string" || !Object.hasOwn(packument.versions, tag)) {
    throw new Error("Registry latest tag is missing or does not identify a published version.");
  }
  parseStableVersion(tag);
  stable.sort((a, b) => compareStableVersions(b.version, a.version));
  return { latest: packument.versions[tag], highest: stable[0], published: versions.map(([,manifest]) => manifest) };
}

export function releaseVersionForHistory(sourceVersion, history, commitSha) {
  parseStableVersion(sourceVersion);
  if (!commitSha || !/^[\da-f]{40}$/i.test(commitSha)) {
    throw new Error("A full 40-character GitHub commit SHA is required");
  }
  if (history && history.published.some(manifest => manifest.releaseCommit === commitSha || manifest.gitHead === commitSha)) {
    return null;
  }
  // The highest stable version, not latest, prevents immutable collisions
  // or accidentally publishing a lower version after a dist-tag rollback.
  return nextReleaseVersion(sourceVersion, history?.highest?.version ?? null);
}
