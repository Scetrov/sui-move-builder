import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCanary } from "../../scripts/maintenance/canary.mjs";
import { loadLedger } from "../../scripts/maintenance/ledger.mjs";
import { canaryMetrics } from "../../scripts/maintenance/metrics.mjs";
import { lanes } from "../../scripts/maintenance/discovery.mjs";

const result = Object.fromEntries(
  lanes.map((lane, index) => {
    const release = {
      lane,
      tag: `${lane}-v1.2.3`,
      commit: String(index).repeat(40),
      cli: { sha256: "a".repeat(64) },
    };
    return [
      lane,
      {
        status: "ok",
        head: release,
        stable: lane !== "devnet" ? release : null,
        releases: [release],
        validation: [release],
      },
    ];
  })
);
const stateDir = await fs.mkdtemp(path.join(tmpdir(), "sui-canary-"));
try {
  const attempts = [];
  let recipeHash = "a".repeat(64);
  let now = Date.parse("2026-01-01T00:00:00Z");
  let failure = false;
  let active = false;
  const run = (retryLanes) =>
    runCanary({
      stateDir,
      recipeHash,
      retryLanes,
      clock: () => now,
      discover: async () => {
        if (failure) throw new Error("unreachable release API");
        return result;
      },
      validate: async ({ lane }) => {
        assert.equal(active, false, "lane builds must be serial");
        active = true;
        attempts.push(lane);
        await Promise.resolve();
        active = false;
        if (lane === "mainnet")
          return { status: "green", stage: "parity", evidence: "first-pass" };
        if (lane === "testnet")
          return {
            status: "transient",
            stage: "acquisition",
            reason: "network timeout",
          };
        return { status: "blocked", stage: "compile", reason: "API drift" };
      },
    });

  const initial = await run();
  assert.deepEqual(attempts, lanes);
  assert.equal(initial.lanes.mainnet.lastValidated.evidence, "first-pass");
  assert.equal(initial.lanes.devnet.lastAttempt.reason, "API drift");
  now += 60_000;
  const unchanged = await run();
  assert.deepEqual(attempts, lanes);
  assert.notEqual(
    unchanged.lanes.devnet.lastDiscovery,
    initial.lanes.devnet.lastDiscovery
  );
  assert.equal(
    unchanged.lanes.devnet.lastAttempt.startedAt,
    initial.lanes.devnet.lastAttempt.startedAt
  );

  // A missed timer tick triggers one current run, not a build for each missed tick.
  now += 8 * 60 * 60 * 1000;
  const next = await run();
  assert.deepEqual(attempts.slice(3), ["testnet"]);
  assert.equal(next.lanes.testnet.lastAttempt.count, 2);
  now += 60 * 60 * 1000;
  await run();
  now += 24 * 60 * 60 * 1000;
  const exhausted = await run();
  assert.deepEqual(attempts.slice(3), ["testnet", "testnet"]);
  assert.equal(exhausted.lanes.testnet.lastAttempt.count, 3);

  failure = true;
  now += 60_000;
  const unavailable = await run();
  assert.equal(
    unavailable.lanes.mainnet.lastDiscovery,
    exhausted.lanes.mainnet.lastDiscovery
  );
  assert.equal(unavailable.lanes.mainnet.discovery.status, "failed");
  assert.equal(
    unavailable.lanes.mainnet.lastValidated.inputKey,
    initial.lanes.mainnet.lastValidated.inputKey
  );
  assert.equal(
    (await loadLedger(stateDir)).lanes.mainnet.discovery.status,
    "failed"
  );
  const ledgerFile = path.join(stateDir, "ledger.json");
  const backupFile = path.join(stateDir, "ledger.backup.json");
  const backup = await fs.readFile(backupFile);
  assert.equal(JSON.parse(backup).schemaVersion, 1);
  // The operator stops writers and preserves the current ledger before recovery.
  await fs.rename(ledgerFile, path.join(stateDir, "ledger.saved.json"));
  await assert.rejects(loadLedger(stateDir), /restore the backup/);
  const restored = path.join(stateDir, "ledger.restore.json");
  await fs.writeFile(restored, backup, { flag: "wx", mode: 0o600 });
  await fs.rename(restored, ledgerFile);
  assert.deepEqual(await loadLedger(stateDir), JSON.parse(backup));
  assert.equal(
    (await loadLedger(stateDir)).lanes.mainnet.lastValidated.inputKey,
    initial.lanes.mainnet.lastValidated.inputKey
  );

  failure = false;
  now += 60_000;
  await run(["devnet"]);
  assert.deepEqual(attempts.slice(5), ["devnet"]);
  recipeHash = "b".repeat(64);
  const revised = await run();
  assert.deepEqual(attempts.slice(6), lanes);
  assert.notEqual(
    revised.lanes.devnet.lastAttempt.inputKey,
    initial.lanes.devnet.lastAttempt.inputKey
  );

  const stable = result.mainnet.head;
  const prerelease = {
    ...stable,
    tag: "mainnet-v1.2.4",
    commit: "9".repeat(40),
    prerelease: true,
  };
  const releaseOrder = [];
  const withPrerelease = await runCanary({
    stateDir,
    recipeHash: "c".repeat(64),
    discover: async () => ({
      ...result,
      mainnet: {
        ...result.mainnet,
        head: prerelease,
        releases: [prerelease, stable],
        validation: [stable, prerelease],
      },
    }),
    validate: async (release) => {
      if (release.lane === "mainnet") releaseOrder.push(release.tag);
      return {
        status: release.prerelease ? "blocked" : "green",
        stage: "parity",
      };
    },
  });
  const publicState = withPrerelease.lanes.mainnet;
  assert.deepEqual(releaseOrder, [stable.tag, prerelease.tag]);
  assert.equal(publicState.lastAttempt.tag, stable.tag);
  assert.equal(publicState.lastValidated.tag, stable.tag);
  assert.equal(publicState.lastPrereleaseAttempt.status, "blocked");
  assert.match(
    canaryMetrics(withPrerelease),
    /sui_canary_prerelease_info\{lane="mainnet".*outcome="blocked"/
  );

  const approvedWithdrawal = {
    tag: prerelease.tag,
    commit: prerelease.commit,
    reason: "Reviewed upstream withdrawal",
  };
  const observation = (await loadLedger(stateDir)).observedTags[prerelease.tag];
  await runCanary({
    stateDir,
    recipeHash: "c".repeat(64),
    clock: () => now,
    discover: async () => ({
      ...result,
      mainnet: { ...result.mainnet, withdrawals: [approvedWithdrawal] },
    }),
    validate: async () => ({ status: "green", stage: "parity" }),
  });
  const persisted = await loadLedger(stateDir);
  assert.deepEqual(persisted.observedTags[prerelease.tag], observation);
  assert.deepEqual(persisted.withdrawnTags[prerelease.tag], {
    ...approvedWithdrawal,
    recordedAt: new Date(now).toISOString(),
  });
  await runCanary({
    stateDir,
    recipeHash: "c".repeat(64),
    discover: async (_, confirmed) => {
      assert.deepEqual(confirmed, persisted.withdrawnTags);
      return result;
    },
    validate: async () => ({ status: "green", stage: "parity" }),
  });
  assert.deepEqual(
    (await loadLedger(stateDir)).withdrawnTags,
    persisted.withdrawnTags
  );

  // Hold the actual shell entrypoint lock without contacting the network.
  const lock = path.join(stateDir, "canary.lock");
  const blocker = spawn("flock", [lock, "sh", "-c", "printf ready; read x"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  try {
    await once(blocker.stdout, "data");
    const before = await fs.readFile(path.join(stateDir, "ledger.json"));
    const overlap = spawnSync(
      "bash",
      ["scripts/maintenance/run-canary.sh", stateDir, "a".repeat(40)],
      { encoding: "utf8", timeout: 5000 }
    );
    assert.equal(overlap.status, 0, overlap.stderr);
    assert.match(overlap.stdout, /another run holds the canary lock/);
    assert.deepEqual(
      await fs.readFile(path.join(stateDir, "ledger.json")),
      before
    );
  } finally {
    blocker.stdin.end("done\n");
    await once(blocker, "close");
  }
} finally {
  await fs.rm(stateDir, { recursive: true, force: true });
}
console.log(
  "[OK] canary serialized attempts, bounded retries, freshness, ledger, and overlap lock"
);
