import assert from "node:assert/strict";
import { digest } from "../../scripts/maintenance/candidate-policy.mjs";
import {
  assertVerifiedHandoff,
  bindHostedBuild,
  compatibilityTag,
  requirePublisherEvidence,
} from "../../scripts/maintenance/handoff-policy.mjs";
import {
  promoteVerifiedRelease,
  reserveVersion,
  rollbackLane,
} from "../../scripts/maintenance/promotion-policy.mjs";

const key = "A".repeat(40);
const commit = "b".repeat(40);
const tagObject = "c".repeat(40);
const baseCommit = "d".repeat(40);
const integrity = `sha512-${Buffer.alloc(64).toString("base64")}`;
const files = [{ path: "dist/lite/index.js", sha256: "e".repeat(64) }];
const claim = {
  lane: "mainnet",
  commit,
  baseCommit,
  upstreamTag: "mainnet-v1.71.1",
  upstreamCommit: "f".repeat(40),
  packageName: "@example/builder",
  packageVersion: "0.6.0",
  files,
  contentSha256: digest(JSON.stringify(files)),
};
const candidate = {
  event: {
    repositoryId: 123,
    headRepositoryId: 123,
    workflowId: 42,
    event: "push",
    conclusion: "success",
    headSha: commit,
  },
  tag: {
    name: compatibilityTag(claim),
    type: "commit",
    commit,
    object: tagObject,
  },
  status: `[GNUPG:] VALIDSIG ${key} 2026-01-01`,
  claim,
};
const policy = {
  repositoryId: 123,
  signalWorkflowId: 42,
  signingFingerprint: key,
  reviewedBaseCommits: { mainnet: baseCommit, testnet: "e".repeat(40) },
  packageName: claim.packageName,
};
const handoff = assertVerifiedHandoff(candidate, policy);
const testnetClaim = {
  ...claim,
  lane: "testnet",
  upstreamTag: "testnet-v1.71.1",
  commit: "a".repeat(40),
  baseCommit: policy.reviewedBaseCommits.testnet,
};
const testnetCandidate = {
  ...candidate,
  event: { ...candidate.event, headSha: testnetClaim.commit },
  tag: {
    ...candidate.tag,
    commit: testnetClaim.commit,
    name: compatibilityTag(testnetClaim),
  },
  claim: testnetClaim,
};
assert.equal(
  assertVerifiedHandoff(testnetCandidate, policy).claim,
  testnetClaim
);
assert.throws(
  () =>
    assertVerifiedHandoff(
      { ...testnetCandidate, claim: { ...testnetClaim, baseCommit } },
      policy
    ),
  /outside the reviewed recipe/
);
const packed = {
  name: claim.packageName,
  version: claim.packageVersion,
  files,
  contentSha256: claim.contentSha256,
  integrity,
  archive: "verified.tgz",
};
const evidence = bindHostedBuild(handoff, packed, 100);
assert.deepEqual(
  requirePublisherEvidence(handoff, packed, evidence, 100),
  evidence
);
assert.throws(
  () =>
    assertVerifiedHandoff(
      {
        ...candidate,
        status: `[GNUPG:] VALIDSIG ${"B".repeat(40)} 2026-01-01`,
      },
      policy
    ),
  /Wrong tag signing key/
);
assert.throws(
  () =>
    assertVerifiedHandoff(
      { ...candidate, claim: { ...claim, baseCommit: "e".repeat(40) } },
      policy
    ),
  /outside the reviewed recipe/
);
assert.throws(
  () =>
    assertVerifiedHandoff(
      { ...candidate, event: { ...candidate.event, headRepositoryId: 124 } },
      policy
    ),
  /Wrong workflow head/
);
assert.throws(
  () =>
    assertVerifiedHandoff(
      { ...candidate, event: { ...candidate.event, headSha: "e".repeat(40) } },
      policy
    ),
  /triggering commit/
);
assert.throws(
  () => requirePublisherEvidence(handoff, packed, evidence, 101),
  /does not belong/
);
assert.throws(
  () =>
    requirePublisherEvidence(
      handoff,
      packed,
      { ...evidence, tagObject: "e".repeat(40) },
      100
    ),
  /does not belong/
);
assert.throws(
  () =>
    requirePublisherEvidence(
      handoff,
      {
        ...packed,
        files: [...files, { path: "package.json", sha256: "e".repeat(64) }],
      },
      evidence,
      100
    ),
  /file bytes differ/
);
assert.throws(
  () => requirePublisherEvidence(handoff, packed, undefined, 100),
  /does not belong/
);
assert.throws(
  () => compatibilityTag({ ...claim, lane: "devnet" }),
  /Only public lanes/
);

const ledger = {};
const reservation = {
  inputKey: "1".repeat(64),
  lane: "mainnet",
  floor: "0.6.0",
  registryVersions: ["0.6.9"],
  signedVersions: ["0.6.10"],
};
assert.equal(reserveVersion(ledger, reservation), "0.6.11");
assert.equal(
  reserveVersion(ledger, {
    ...reservation,
    lane: "testnet",
    inputKey: "2".repeat(64),
  }),
  "0.6.12"
);
assert.equal(reserveVersion(ledger, reservation), "0.6.11");

const tags = {
  latest: "0.5.1",
  "sui-mainnet": "0.5.2",
  "sui-testnet": "0.5.3",
};
const versions = new Map([["0.5.2", { exists: true, integrity }]]);
const calls = [];
let lock = false;
let hold = false;
let interrupted = true;
let changedHead = false;
let superseded = false;
const io = {
  async withRegistryLock(run) {
    assert.equal(lock, false);
    lock = true;
    try {
      return await run();
    } finally {
      lock = false;
    }
  },
  readStableHead: () => ({
    tag: changedHead ? "mainnet-v1.71.2" : claim.upstreamTag,
    commit: claim.upstreamCommit,
    prerelease: false,
  }),
  readNewestClaim: () => ({
    tagObject: superseded ? "e".repeat(40) : tagObject,
    version: claim.packageVersion,
  }),
  readLaneHold: () => ({ held: hold }),
  recordExpectedIntegrity(proof) {
    assert.equal(lock, true);
    calls.push(`record:${proof.integrity}`);
  },
  readVersion: (_name, version) => versions.get(version) ?? { exists: false },
  readChannel: (_name, tag) => tags[tag],
  publishVerifiedArchive(archive, tag, sha) {
    assert.equal(lock, true);
    assert.equal(archive, "verified.tgz");
    assert.equal(tag, "sui-intake");
    assert.equal(sha, integrity);
    assert.equal(calls.at(-1), `record:${integrity}`);
    versions.set("0.6.0", { exists: true, integrity });
    calls.push("published");
  },
  moveChannel(_name, tag, version) {
    assert.equal(lock, true);
    assert.equal(tag, "sui-mainnet");
    if (interrupted) throw new Error("interrupted after immutable publish");
    tags[tag] = version;
  },
  establishLaneHold() {
    assert.equal(lock, true);
    hold = true;
  },
};
const promote = () =>
  promoteVerifiedRelease(
    { handoff, packed, evidence, protectedRunId: 100 },
    io
  );
await assert.rejects(promote(), /interrupted/);
assert.equal(tags["sui-mainnet"], "0.5.2");
interrupted = false;
changedHead = true;
await assert.rejects(promote(), /newest eligible upstream/);
changedHead = false;
superseded = true;
await assert.rejects(promote(), /newest signed claim/);
superseded = false;
versions.set("0.6.0", { exists: true, integrity: "conflicting" });
await assert.rejects(promote(), /integrity conflicts/);
versions.set("0.6.0", { exists: true, integrity });
assert.equal((await promote()).status, "promoted");
assert.equal((await promote()).status, "already-promoted");
assert.equal(calls.filter((call) => call === "published").length, 1);
assert.equal(
  (
    await rollbackLane(
      {
        lane: "mainnet",
        packageName: claim.packageName,
        targetVersion: "0.5.2",
        retainedIntegrity: integrity,
      },
      io
    )
  ).status,
  "rolled-back"
);
await assert.rejects(promote(), /held/);
assert.deepEqual(tags, {
  latest: "0.5.1",
  "sui-mainnet": "0.5.2",
  "sui-testnet": "0.5.3",
});
console.log(
  "[OK] signed handoff and packed evidence binding, reservation, resume and rollback policy"
);
