import assert from "node:assert/strict";
import { digest } from "./candidate-policy.mjs";

const fullCommit = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const npmIntegrity = /^sha512-[A-Za-z0-9+/]{86}==$/;
const publicLanes = ["mainnet", "testnet"];

export function compatibilityTag(claim) {
  assert.ok(
    publicLanes.includes(claim.lane),
    "Only public lanes can authorize handoff"
  );
  assert.match(claim.packageVersion, version);
  assert.match(
    claim.upstreamTag,
    new RegExp(`^${claim.lane}-v(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$`)
  );
  return `compat/${claim.lane}/${claim.upstreamTag}/${claim.packageVersion}`;
}

export function assertTagSignature(status, expectedFingerprint) {
  assert.match(expectedFingerprint, /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/);
  const records = status
    .split("\n")
    .filter((line) => line.startsWith("[GNUPG:] "));
  assert.ok(
    !records.some((line) =>
      /^\[GNUPG:\] (?:BADSIG|ERRSIG|EXPSIG|EXPKEYSIG|REVKEYSIG|KEYREVOKED|KEYEXPIRED|NO_PUBKEY)\b/.test(
        line
      )
    ),
    "Invalid tag signature status"
  );
  const signatures = records.filter((line) =>
    line.startsWith("[GNUPG:] VALIDSIG ")
  );
  assert.equal(
    signatures.length,
    1,
    "Expected exactly one valid tag signature"
  );
  assert.equal(
    signatures[0].split(/\s+/)[2],
    expectedFingerprint,
    "Wrong tag signing key"
  );
}

function assertReceiptFiles(receipt) {
  assert.match(receipt.contentSha256, sha256);
  assert.ok(
    Array.isArray(receipt.files) &&
      receipt.files.length > 0 &&
      receipt.files.length <= 256
  );
  let previous = "";
  for (const file of receipt.files) {
    assert.match(file.path, /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/);
    assert.ok(
      !file.path.split("/").some((part) => part === "." || part === "..")
    );
    assert.ok(previous < file.path, "Receipt paths must be unique and sorted");
    assert.match(file.sha256, sha256);
    previous = file.path;
  }
  assert.equal(
    digest(JSON.stringify(receipt.files)),
    receipt.contentSha256,
    "Receipt content digest mismatch"
  );
}

export function assertVerifiedHandoff({ event, tag, status, claim }, policy) {
  assert.equal(
    event.repositoryId,
    policy.repositoryId,
    "Wrong fork repository"
  );
  assert.equal(
    event.headRepositoryId,
    policy.repositoryId,
    "Wrong workflow head repository"
  );
  assert.equal(
    event.workflowId,
    policy.signalWorkflowId,
    "Wrong triggering workflow"
  );
  assert.equal(
    event.event,
    "push",
    "Signed handoff requires a push-triggered signal"
  );
  assert.equal(
    event.conclusion,
    "success",
    "Triggering workflow did not complete successfully"
  );
  assert.match(event.headSha, fullCommit);
  assert.match(tag.object, fullCommit);
  assert.equal(
    tag.name,
    compatibilityTag(claim),
    "Wrong resolved compatibility tag"
  );
  assert.equal(
    tag.type,
    "commit",
    "Compatibility tag must directly name a commit"
  );
  assert.equal(
    tag.commit,
    event.headSha,
    "Tag does not name the triggering commit"
  );
  assert.equal(
    claim.commit,
    tag.commit,
    "Receipt does not name its tag commit"
  );
  assert.match(claim.upstreamCommit, fullCommit);
  assert.equal(
    claim.baseCommit,
    policy.reviewedBaseCommit,
    "Candidate is outside the reviewed recipe"
  );
  assert.equal(
    claim.packageName,
    policy.packageName,
    "Wrong fork package identity"
  );
  assertTagSignature(status, policy.signingFingerprint);
  assertReceiptFiles(claim);
  return {
    tagObject: tag.object,
    tagName: tag.name,
    commit: tag.commit,
    claim,
  };
}

export function bindHostedBuild(handoff, packed, protectedRunId) {
  const claim = handoff.claim;
  assert.equal(
    packed.name,
    claim.packageName,
    "Rebuild used a different package name"
  );
  assert.equal(
    packed.version,
    claim.packageVersion,
    "Rebuild used a different package version"
  );
  assert.deepEqual(
    packed.files,
    claim.files,
    "Shipped file bytes differ from the signed server result"
  );
  assert.equal(
    packed.contentSha256,
    claim.contentSha256,
    "Shipped content digest differs from the signed server result"
  );
  assert.match(packed.integrity, npmIntegrity);
  assert.match(String(protectedRunId), /^[1-9]\d*$/);
  return {
    runId: String(protectedRunId),
    tagObject: handoff.tagObject,
    tagName: handoff.tagName,
    commit: handoff.commit,
    packageName: claim.packageName,
    version: claim.packageVersion,
    contentSha256: packed.contentSha256,
    integrity: packed.integrity,
  };
}

// The publisher loads evidence and archive from the same protected run and
// computes archive evidence itself without executing candidate code.
export function requirePublisherEvidence(
  handoff,
  packed,
  evidence,
  protectedRunId
) {
  assert.deepEqual(
    evidence,
    bindHostedBuild(handoff, packed, protectedRunId),
    "Hosted package evidence does not belong to this signed handoff and protected run"
  );
  return evidence;
}
