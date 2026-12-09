import assert from "node:assert/strict";
import { loadLedger, persistLedger } from "./ledger.mjs";
import { digest } from "./candidate-policy.mjs";
import { lanes } from "./discovery.mjs";

const maxAttempts = 3;
const retryDelay = 30 * 60 * 1000;
const maxInputsPerLane = 32;
const sha256 = /^[0-9a-f]{64}$/;

function laneState(ledger, lane) {
  return (ledger.lanes[lane] ??= { attempts: {} });
}

function inputKey(release, recipeHash) {
  return digest(
    JSON.stringify([
      release.lane,
      release.tag,
      release.commit,
      release.tagObject ?? null,
      release.cli.sha256,
      recipeHash,
    ])
  );
}

function keepRecentInputs(state, keep) {
  const keys = Object.keys(state.attempts);
  keys.sort((a, b) =>
    state.attempts[b].startedAt.localeCompare(state.attempts[a].startedAt)
  );
  for (const key of keys.slice(maxInputsPerLane)) {
    if (
      key !== keep &&
      key !== state.lastValidated?.inputKey &&
      key !== state.lastPrereleaseValidated?.inputKey
    )
      delete state.attempts[key];
  }
}

function eligible(old, force, now) {
  if (!old || force) return true;
  if (old.status !== "transient" && old.status !== "running") return false;
  if (old.count >= maxAttempts) return false;
  const previous = Date.parse(old.finishedAt ?? old.startedAt);
  return now >= previous + retryDelay * 2 ** (old.count - 1);
}

export async function runCanary({
  stateDir,
  recipeHash,
  discover,
  validate,
  retryLanes = [],
  clock = Date.now,
  reconcile,
  afterCheckpoint,
}) {
  assert.match(recipeHash, sha256, "Missing reviewed recipe SHA-256");
  assert.ok(
    retryLanes.every((lane) => lanes.includes(lane)),
    "Invalid manual retry lane"
  );
  const time = () => new Date(clock()).toISOString();
  const ledger = await loadLedger(stateDir);
  const save = async () => {
    await persistLedger(stateDir, ledger);
    await afterCheckpoint?.(ledger);
  };
  ledger.lastRun = { startedAt: time(), status: "discovering" };
  await save();

  let discovery;
  try {
    discovery = await discover(ledger.observedTags, ledger.withdrawnTags ?? {});
  } catch (error) {
    discovery = Object.fromEntries(
      lanes.map((lane) => [lane, { status: "failed", error: error.message }])
    );
  }
  for (const lane of lanes) {
    const result = discovery[lane];
    const state = laneState(ledger, lane);
    state.discovery = { attemptedAt: time(), status: result.status };
    for (const withdrawal of result.withdrawals ?? []) {
      ledger.withdrawnTags ??= {};
      ledger.withdrawnTags[withdrawal.tag] ??= {
        ...withdrawal,
        recordedAt: time(),
      };
    }
    if (result.status !== "ok") {
      state.discovery.reason = result.error;
      continue;
    }
    state.lastDiscovery = time();
    state.head = result.head;
    state.stable = result.stable;
    for (const release of result.releases) {
      ledger.observedTags[release.tag] = {
        commit: release.commit,
        tagObject: release.tagObject,
        releaseId: release.releaseId,
        prerelease: release.prerelease,
      };
    }
  }
  ledger.lastRun.status = "validating";
  await reconcile?.(ledger);
  await save();

  // Checkpoint before and after each serial candidate. If the host is killed,
  // a persisted running attempt consumes a retry and is not mistaken for green.
  for (const lane of lanes) {
    const result = discovery[lane];
    if (result.status !== "ok") continue;
    const state = laneState(ledger, lane);
    for (const release of result.validation) {
      const key = inputKey(release, recipeHash);
      const old = state.attempts[key];
      const force = retryLanes.includes(lane);
      if (!eligible(old, force, clock())) continue;
      const attempt = {
        inputKey: key,
        tag: release.tag,
        commit: release.commit,
        recipeHash,
        startedAt: time(),
        count: force ? 1 : (old?.count ?? 0) + 1,
        stage: "validation",
        status: "running",
      };
      const prerelease = lane !== "devnet" && release.prerelease === true;
      state.attempts[key] = attempt;
      state[prerelease ? "lastPrereleaseAttempt" : "lastAttempt"] = attempt;
      keepRecentInputs(state, key);
      await save();
      let outcome;
      try {
        outcome = await validate(release, { inputKey: key });
        assert.ok(
          ["green", "blocked", "transient"].includes(outcome.status),
          "Invalid validator outcome"
        );
        assert.match(outcome.stage, /^[a-z][a-z-]{0,63}$/);
      } catch (error) {
        outcome = {
          status: "blocked",
          stage: "validator",
          reason: error.message,
        };
      }
      Object.assign(attempt, {
        status: outcome.status,
        stage: outcome.stage,
        finishedAt: time(),
        ...(outcome.reason
          ? { reason: String(outcome.reason).slice(0, 500) }
          : {}),
        ...(outcome.evidence ? { evidence: outcome.evidence } : {}),
      });
      if (attempt.status === "green")
        state[prerelease ? "lastPrereleaseValidated" : "lastValidated"] =
          attempt;
      await save();
    }
  }

  ledger.lastRun.finishedAt = time();
  ledger.lastRun.status = "finished";
  await save();
  return ledger;
}
