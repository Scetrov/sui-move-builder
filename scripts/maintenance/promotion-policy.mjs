import assert from "node:assert/strict";
import { requirePublisherEvidence } from "./handoff-policy.mjs";

const publicLanes = ["mainnet", "testnet"];
const intakeTag = "sui-intake";
const exactVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function channel(lane) {
  assert.ok(
    publicLanes.includes(lane),
    "Devnet and unknown lanes may not publish"
  );
  return `sui-${lane}`;
}

function versionTuple(value) {
  assert.match(value, exactVersion);
  return value.split(".").map(BigInt);
}

function compareVersion(a, b) {
  const x = versionTuple(a),
    y = versionTuple(b);
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  }
  return 0;
}

// Call with the across-lane ledger lock held. Persist the reservation before
// packing; a retry of the same reviewed input reuses it, not the next number.
export function reserveVersion(
  ledger,
  { inputKey, lane, floor, registryVersions, signedVersions }
) {
  channel(lane);
  assert.match(inputKey, /^[0-9a-f]{64}$/);
  ledger.reservations ??= {};
  const existing = ledger.reservations[inputKey];
  if (existing) {
    assert.equal(
      existing.lane,
      lane,
      "Cannot reuse a reservation across lanes"
    );
    return existing.version;
  }
  const versions = [
    floor,
    ...registryVersions.filter((entry) => exactVersion.test(entry)),
    ...signedVersions,
    ...Object.values(ledger.reservations).map(({ version }) => version),
  ];
  const highest = versions.reduce((a, b) =>
    compareVersion(a, b) >= 0 ? a : b
  );
  const [major, minor, patch] = versionTuple(highest);
  const version = `${major}.${minor}.${patch + 1n}`;
  ledger.reservations[inputKey] = { lane, version };
  return version;
}

async function assertEligible(
  claim,
  tagObject,
  { readStableHead, readNewestClaim, readLaneHold }
) {
  const hold = await readLaneHold(claim.lane);
  assert.ok(hold && typeof hold.held === "boolean", "Cannot verify lane hold");
  assert.equal(hold.held, false, "Promotion is held by the operator");
  const stable = await readStableHead(claim.lane);
  assert.ok(
    stable?.prerelease === false &&
      stable.tag === claim.upstreamTag &&
      stable.commit === claim.upstreamCommit,
    "Candidate is not for the newest eligible upstream head"
  );
  const newest = await readNewestClaim(claim.lane, stable);
  assert.ok(
    newest?.tagObject === tagObject && newest.version === claim.packageVersion,
    "Candidate is not the newest signed claim for this head"
  );
}

export async function promoteVerifiedRelease(
  { handoff, packed, evidence, protectedRunId },
  io
) {
  requirePublisherEvidence(handoff, packed, evidence, protectedRunId);
  const claim = handoff.claim;
  const tag = channel(claim.lane);
  return io.withRegistryLock(async () => {
    await assertEligible(claim, handoff.tagObject, io);
    // This durable record binds retries to the immutable expected registry
    // integrity before the first write, including publish without promotion.
    await io.recordExpectedIntegrity(evidence);
    let version = await io.readVersion(claim.packageName, claim.packageVersion);
    assert.ok(
      version && typeof version.exists === "boolean",
      "Cannot verify registry version"
    );
    if (!version.exists) {
      // The adapter must hash the read-only archive again immediately before
      // handing it to npm; a path alone is not publishing authority.
      await io.publishVerifiedArchive(
        packed.archive,
        intakeTag,
        evidence.integrity
      );
      version = await io.readVersion(claim.packageName, claim.packageVersion);
    }
    assert.ok(
      version?.exists && version.integrity === evidence.integrity,
      "Registry version integrity conflicts with hosted evidence"
    );
    const current = await io.readChannel(claim.packageName, tag);
    if (current === claim.packageVersion)
      return { status: "already-promoted", version: current };
    // The upstream or newest signed claim can change during the publish call.
    await assertEligible(claim, handoff.tagObject, io);
    await io.moveChannel(claim.packageName, tag, claim.packageVersion);
    return { status: "promoted", version: claim.packageVersion };
  });
}

export async function rollbackLane(
  { lane, packageName, targetVersion, retainedIntegrity },
  io
) {
  const tag = channel(lane);
  versionTuple(targetVersion);
  assert.match(retainedIntegrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  return io.withRegistryLock(async () => {
    const target = await io.readVersion(packageName, targetVersion);
    assert.ok(
      target?.exists && target.integrity === retainedIntegrity,
      "Rollback needs a retained verified release"
    );
    await io.establishLaneHold(lane, targetVersion);
    assert.equal(
      (await io.readLaneHold(lane))?.held,
      true,
      "Rollback requires a durable lane hold"
    );
    await io.moveChannel(packageName, tag, targetVersion);
    return { status: "rolled-back", version: targetVersion };
  });
}
