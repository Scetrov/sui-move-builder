import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  assertCandidateOverrides,
  assertPublicVerifierLocks,
  assertReviewedInputs,
  candidateManifestPath,
  currentLock,
  digest,
} from "./candidate-policy.mjs";
import { verifyCandidateRuntime } from "./verify-candidate-runtime.mjs";
import { packCandidate } from "./pack-evidence.mjs";
import { loadBytecodeVerifierManifest } from "../verification/bytecode-verifier-manifest.mjs";

// Invoke from trusted policy in a credentialless Linux container. The container
// supervisor approves the checkout and mounts the checksum-verified CLI and
// independently resolved manifest. Never take either from a candidate signal.
const [trustedManifest, verifiedCli, ...extra] = process.argv.slice(2);
assert.ok(
  path.isAbsolute(trustedManifest ?? "") &&
    path.isAbsolute(verifiedCli ?? "") &&
    (extra.length === 0 ||
      (extra.length === 1 && extra[0] === "--maintenance-gates")),
  "Usage: validate-frozen-candidate.mjs /trusted/manifest.json /trusted/sui [--maintenance-gates]"
);
const repo = process.cwd();
const expected = JSON.parse(await fs.readFile(trustedManifest, "utf8"));
assertReviewedInputs(expected);
assert.deepEqual(
  JSON.parse(await fs.readFile(candidateManifestPath, "utf8")),
  expected,
  "Candidate manifest does not match trusted inputs"
);
const overrides = expected.wasmOverrides ?? {};
for (const [key, value] of Object.entries(overrides)) {
  switch (key) {
    case "SUI_WASM_FASTCRYPTO_REV":
      assert.match(value, /^[0-9a-f]{40}$/);
      break;
    case "SUI_WASM_TOKIO_VERSION":
      assert.match(value, /^\d+\.\d+\.\d+$/);
      break;
    default:
      throw new Error(`Unknown reviewed WASM override: ${key}`);
  }
}
assertCandidateOverrides(process.env, expected, overrides);
const cliVersion = spawnSync(verifiedCli, ["--version"], {
  encoding: "utf8",
  timeout: 15_000,
  maxBuffer: 4096,
});
if (cliVersion.error) throw cliVersion.error;
assert.equal(cliVersion.status, 0, "Official CLI version probe failed");
const identity = /^sui ([0-9.]+)-([0-9a-f]{12,40})$/.exec(
  cliVersion.stdout.trim()
);
assert.ok(
  identity &&
    identity[1] === expected.sui.version &&
    expected.sui.commit.startsWith(identity[2]),
  "Wrong official CLI identity"
);

const workspace = path.join(repo, ".sui-build");
const dist = path.join(repo, "dist");
for (const dir of [workspace, dist, path.join(repo, "node_modules")]) {
  await assert.rejects(
    fs.access(dir),
    { code: "ENOENT" },
    `Frozen validation requires a fresh checkout: ${dir}`
  );
}
const approvedEnvironment = [
  "PATH",
  "HOME",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "RUSTUP_TOOLCHAIN",
  "BROWSER_BIN",
  "SUI_MAINTENANCE_FIXTURES_DIR",
  "TMPDIR",
  "LANG",
  "CI",
];
const env = Object.fromEntries(
  approvedEnvironment.flatMap((key) =>
    process.env[key] ? [[key, process.env[key]]] : []
  )
);
Object.assign(env, overrides, {
  SUI_VERSION: expected.sui.version,
  SUI_TAG: expected.sui.tag,
  SUI_COMMIT: expected.sui.commit,
  SUI_CLI: verifiedCli,
  CARGO_BUILD_JOBS: "4",
});
const rustc = spawnSync("rustc", ["--version"], {
  env,
  encoding: "utf8",
  timeout: 15_000,
  maxBuffer: 4096,
});
if (rustc.error) throw rustc.error;
const rustVersion = /^rustc (\d+\.\d+\.\d+)\s/.exec(rustc.stdout)?.[1];
assert.ok(
  rustc.status === 0 &&
    (rustVersion === expected.rustVersion ||
      rustVersion?.startsWith(`${expected.rustVersion}.`)),
  "Wrong image Rust version"
);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    env: { ...env, ...options },
    stdio: "inherit",
    timeout: 45 * 60 * 1000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} ${args.join(" ")} failed`);
}
function frozenEnv(file) {
  return {
    SUI_WASM_FROZEN_LOCK: path.join(repo, file),
    SUI_WASM_FROZEN_LOCK_SHA256: expected.cargoLocks[file],
  };
}
assert.equal(
  digest(await fs.readFile("package-lock.json")),
  expected.npmLockSha256,
  "Wrong npm lock SHA-256"
);
const { manifest } = loadBytecodeVerifierManifest(repo);
const publicRoutes =
  expected.lane === "devnet"
    ? []
    : assertPublicVerifierLocks(manifest, Object.keys(expected.cargoLocks));
if (expected.lane !== "devnet") {
  // Public candidates must ship the current verifier matching the selected pin.
  // The manifest and its generated config are reviewed base files, not candidate edits.
  run("node", ["scripts/verification/validate-bytecode-verifiers.mjs"]);
  run("node", ["test/integration/run.mjs", "cli-pipeline-table"]);
}
run("npm", ["ci", "--ignore-scripts"]);
run("npm", ["run", "prepare:wasm"], frozenEnv(currentLock));
run("npm", ["run", "build:wasm:prepared"], frozenEnv(currentLock));
run("npm", ["run", "build:js"]);
for (const file of Object.keys(expected.cargoLocks).sort()) {
  if (file === currentLock) continue;
  const route = path.basename(file, ".lock");
  run("npm", ["run", "build:bytecode-verifier", "--", "--verifier", route], {
    ...Object.fromEntries(
      Object.keys(overrides).map((key) => [key, undefined])
    ),
    ...frozenEnv(file),
  });
}
const evidence = await verifyCandidateRuntime({
  expected,
  workspace,
  dist,
  cli: verifiedCli,
});
assert.equal(
  digest(await fs.readFile("package-lock.json")),
  expected.npmLockSha256,
  "npm lock changed during frozen validation"
);
console.log(`Frozen build evidence: ${JSON.stringify(evidence)}`);
if (extra.length) {
  run("npm", ["run", `test:maintenance:${expected.lane}`], {
    SUI_MAINTENANCE_FIXTURE_MANIFEST: trustedManifest,
  });
  if (expected.lane === "devnet") {
    run("node", ["test/integration/run.mjs", "semantic"]);
  } else {
    run("npm", ["run", "release:check"]);
    run("npm", ["run", "test:audit"]);
    run("npm", ["run", "test:browser"]);
    for (const { verifier } of publicRoutes) {
      for (const fixture of manifest.verifiers[verifier].knownFixtures) {
        run("node", [
          "scripts/verification/prove-bytecode-verifier-fixture.mjs",
          "--verifier-id",
          verifier,
          "--fixture",
          fixture.name,
          "--refresh-fixture",
        ]);
      }
    }
    const { name } = JSON.parse(await fs.readFile("package.json", "utf8"));
    const pack = await packCandidate({
      repo,
      output: path.join(workspace, "candidate-pack"),
      expected: {
        name,
        version: expected.packageVersion,
        verifierRoutes: publicRoutes.map(({ distPath }) => distPath),
      },
    });
    console.log(`Packed build evidence: ${JSON.stringify(pack)}`);
  }
}
