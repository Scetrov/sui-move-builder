import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCanary } from "../../scripts/maintenance/canary.mjs";
import { loadLedger } from "../../scripts/maintenance/ledger.mjs";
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
  assert.ok(
    JSON.parse(
      await fs.readFile(path.join(stateDir, "ledger.backup.json"), "utf8")
    ).schemaVersion === 1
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
