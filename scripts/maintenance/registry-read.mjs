import assert from "node:assert/strict";

const packageName = /^@[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*$/;
const npmIntegrity = /^sha512-[A-Za-z0-9+/]{86}==$/;

export async function readRegistryRelease(
  name,
  channel,
  version,
  fetchImpl = fetch
) {
  assert.match(name, packageName);
  assert.ok(
    channel === "sui-mainnet" || channel === "sui-testnet",
    "Unsupported registry lane tag"
  );
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  const response = await fetchImpl(
    `https://registry.npmjs.org/${encodeURIComponent(name)}`,
    {
      headers: { accept: "application/vnd.npm.install-v1+json" },
      redirect: "error",
      signal: globalThis.AbortSignal.timeout(20_000),
    }
  );
  if (response.status === 404) return { channelVersion: null, integrity: null };
  if (!response.ok)
    throw new Error(`npm metadata returned HTTP ${response.status}`);
  const metadata = await response.json();
  assert.equal(metadata.name, name, "npm metadata names a different package");
  assert.ok(
    metadata["dist-tags"] && metadata.versions,
    "Incomplete npm metadata"
  );
  const entry = metadata.versions[version];
  const integrity = entry?.dist?.integrity ?? null;
  if (entry) {
    assert.equal(
      entry.version,
      version,
      "npm metadata names a different version"
    );
    assert.match(
      integrity ?? "",
      npmIntegrity,
      "npm version has no verifiable integrity"
    );
  }
  return { channelVersion: metadata["dist-tags"][channel] ?? null, integrity };
}
