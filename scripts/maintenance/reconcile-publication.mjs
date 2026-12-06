import assert from "node:assert/strict";

const publicLanes = ["mainnet", "testnet"];

function anchoredResult(hosted, handoff) {
  return (
    hosted &&
    hosted.tagObject === handoff.tagObject &&
    hosted.commit === handoff.commit &&
    hosted.packageName === handoff.packageName &&
    hosted.version === handoff.version
  );
}

// Both readers are read-only and must resolve the signed ref and protected run
// outside the candidate checkout. A run signal alone does not identify a package.
export async function reconcilePublication(
  ledger,
  { readHosted, readRegistry, clock = Date.now }
) {
  for (const lane of publicLanes) {
    const state = ledger.lanes[lane];
    const handoff = state?.handoff;
    if (!handoff) continue;
    const checkedAt = new Date(clock()).toISOString();
    let hostedTerminal = false;
    const publishState = (details) => {
      state.publication = {
        checkedAt,
        tagObject: handoff.tagObject,
        hostedTerminal,
        ...details,
      };
    };
    try {
      const hosted = await readHosted(handoff);
      if (!hosted || hosted.status === "pending") {
        publishState({ status: "awaiting" });
        continue;
      }
      assert.ok(
        anchoredResult(hosted, handoff),
        "Hosted run does not belong to this handoff"
      );
      if (hosted.status === "failed" || hosted.status === "blocked") {
        hostedTerminal = true;
        publishState({
          status: "blocked",
          stage: "hosted",
          evidence: hosted.evidence,
        });
        continue;
      }
      assert.equal(hosted.status, "verified", "Unknown hosted result");
      hostedTerminal = true;
      assert.match(handoff.contentSha256, /^[0-9a-f]{64}$/);
      assert.equal(
        hosted.contentSha256,
        handoff.contentSha256,
        "Hosted content does not match signed files"
      );
      assert.match(hosted.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
      if (handoff.integrity !== undefined) {
        assert.equal(
          hosted.integrity,
          handoff.integrity,
          "Hosted package integrity does not match the handoff"
        );
      }
      handoff.integrity = hosted.integrity;
      const registry = await readRegistry(
        handoff.packageName,
        `sui-${lane}`,
        handoff.version
      );
      if (registry.integrity && registry.integrity !== handoff.integrity) {
        throw new Error("Registry version integrity differs from the handoff");
      }
      if (registry.channelVersion !== handoff.version || !registry.integrity) {
        publishState({
          status: "awaiting",
          stage: "registry",
          evidence: hosted.evidence,
        });
        continue;
      }
      publishState({ status: "published", evidence: hosted.evidence });
      state.lastPromoted = {
        tag: handoff.tag,
        version: handoff.version,
        commit: handoff.commit,
        integrity: handoff.integrity,
        checkedAt,
      };
    } catch (error) {
      publishState({
        status: "blocked",
        stage: "reconcile",
        reason: String(error.message).slice(0, 300),
      });
    }
  }
}
