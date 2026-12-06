import assert from "node:assert/strict";
import { newLedger } from "../../scripts/maintenance/ledger.mjs";
import { reconcilePublication } from "../../scripts/maintenance/reconcile-publication.mjs";
import { canaryMetrics } from "../../scripts/maintenance/metrics.mjs";
import { readRegistryRelease } from "../../scripts/maintenance/registry-read.mjs";

const ledger = newLedger();
const tagObject = "a".repeat(40);
const commit = "b".repeat(40);
const signedAt = "2026-01-01T00:00:00Z";
const integrity = `sha512-${Buffer.alloc(64).toString("base64")}`;
const contentSha256 = "c".repeat(64);
for (const lane of ["mainnet", "testnet", "devnet"]) {
  const tag = `${lane}-v1.71.1`;
  ledger.lanes[lane] = {
    lastDiscovery: signedAt,
    head: { tag },
    discovery: { status: "ok" },
    lastAttempt: { tag, startedAt: signedAt, stage: "parity", status: "green" },
    lastValidated: { tag },
    handoff: {
      tag,
      tagObject,
      commit,
      signedAt,
      version: "0.6.0",
      contentSha256,
      packageName: "@example/builder",
    },
    lastPromoted: { tag: `${lane}-v1.71.0`, version: "0.5.1" },
  };
}
const noRegistry = () => {
  throw new Error("not expected to read registry");
};
const verified = {
  status: "verified",
  tagObject,
  commit,
  version: "0.6.0",
  integrity,
  contentSha256,
  packageName: "@example/builder",
};

await reconcilePublication(ledger, {
  readHosted: () => null,
  readRegistry: noRegistry,
});
assert.equal(ledger.lanes.mainnet.publication.status, "awaiting");
assert.equal(ledger.lanes.devnet.publication, undefined);
assert.match(
  canaryMetrics(ledger),
  /pending_handoff_timestamp_seconds\{lane="mainnet"\} 1767225600/
);
assert.doesNotMatch(
  canaryMetrics(ledger),
  /pending_handoff_timestamp_seconds\{lane="devnet"\}/
);

const channels = [];
await reconcilePublication(ledger, {
  readHosted: ({ tag }) =>
    tag.startsWith("testnet") ? { ...verified, status: "blocked" } : verified,
  readRegistry: (name, channel, version) => {
    assert.equal(name, "@example/builder");
    channels.push(channel);
    return { channelVersion: version, integrity };
  },
});
assert.deepEqual(channels, ["sui-mainnet"]);
assert.equal(ledger.lanes.mainnet.lastPromoted.version, "0.6.0");
assert.equal(ledger.lanes.testnet.lastPromoted.version, "0.5.1");
assert.equal(ledger.lanes.testnet.publication.status, "blocked");
assert.doesNotMatch(
  canaryMetrics(ledger),
  /pending_handoff_timestamp_seconds\{lane="testnet"\}/
);
assert.match(canaryMetrics(ledger), /publication_blocked\{lane="testnet"\} 1/);

await reconcilePublication(ledger, {
  readHosted: () => ({ ...verified, tagObject: "c".repeat(40) }),
  readRegistry: noRegistry,
});
assert.equal(ledger.lanes.mainnet.publication.hostedTerminal, false);
assert.equal(ledger.lanes.mainnet.lastPromoted.version, "0.6.0");
await reconcilePublication(ledger, {
  readHosted: () => verified,
  readRegistry: () => ({
    integrity: "sha512-conflict",
    channelVersion: "0.6.0",
  }),
});
assert.equal(ledger.lanes.mainnet.publication.status, "blocked");
assert.match(
  ledger.lanes.testnet.publication.reason,
  /Registry version integrity differs/
);
const metadata = await readRegistryRelease(
  "@example/builder",
  "sui-mainnet",
  "0.6.0",
  (url) => {
    assert.equal(url, "https://registry.npmjs.org/%40example%2Fbuilder");
    return Promise.resolve(
      globalThis.Response.json({
        name: "@example/builder",
        "dist-tags": {
          latest: "0.5.1",
          "sui-mainnet": "0.6.0",
          "sui-testnet": "0.5.2",
        },
        versions: { "0.6.0": { version: "0.6.0", dist: { integrity } } },
      })
    );
  }
);
assert.deepEqual(metadata, { channelVersion: "0.6.0", integrity });
console.log(
  "[OK] hosted handoff reconciliation, independent npm state and canary metrics"
);
