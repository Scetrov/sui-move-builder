import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertCandidateOverrides,
  assertCandidateRuntime,
  candidateManifestPath,
  digest,
  verifyCandidateChanges,
} from "../../scripts/maintenance/candidate-policy.mjs";
import {
  assertEffectiveCargoLock,
  readFrozenCargoLock,
} from "../../scripts/wasm/frozen-lock.mjs";

const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const cargoPath = "maintenance-inputs/cargo/current.lock";
const cargo = Buffer.from("version = 4\n");
const npmLock = {
  name: "example",
  version: "1.0.0",
  lockfileVersion: 3,
  packages: {
    "": { name: "example", version: "1.0.0" },
    "node_modules/component": {
      version: "2.0.0",
      resolved: "https://registry.npmjs.org/component/-/component-2.0.0.tgz",
      integrity: "sha512-pinned",
    },
  },
};
const base = new Map([
  [
    "sui-version.json",
    json({ version: "1.71.0", tag: "mainnet-v1.71.0", commit: "b".repeat(40) }),
  ],
  [
    "package.json",
    json({
      name: "example",
      version: "1.0.0",
      scripts: { build: "node build.mjs" },
    }),
  ],
  ["package-lock.json", json(npmLock)],
]);
npmLock.version = "1.0.1";
npmLock.packages[""].version = "1.0.1";
const expected = {
  schemaVersion: 1,
  baseCommit: "b".repeat(40),
  lane: "mainnet",
  sui: { version: "1.71.1", tag: "mainnet-v1.71.1", commit: "a".repeat(40) },
  cli: {
    url: "https://github.com/MystenLabs/sui/releases/download/mainnet-v1.71.1/sui-mainnet-v1.71.1-ubuntu-x86_64.tgz",
    sha256: "c".repeat(64),
  },
  image: `docker.io/library/rust@sha256:${"d".repeat(64)}`,
  rustVersion: "1.92",
  binaryenSha256: "e".repeat(64),
  packageVersion: "1.0.1",
  npmLockSha256: digest(json(npmLock)),
  cargoLocks: { [cargoPath]: digest(cargo) },
  fixtures: [{ id: "basics", sha256: "f".repeat(64) }],
};
const candidate = new Map([
  [candidateManifestPath, json(expected)],
  ["sui-version.json", json(expected.sui)],
  [
    "package.json",
    json({ ...JSON.parse(base.get("package.json")), version: "1.0.1" }),
  ],
  ["package-lock.json", json(npmLock)],
  [cargoPath, cargo],
]);
function verify(edits = [], extraPaths = [], recipe = expected) {
  const files = new Map([...candidate, ...edits]);
  return verifyCandidateChanges({
    expected: recipe,
    paths: [...new Set([...files.keys(), ...extraPaths])],
    readBase: (file) => base.get(file),
    readCandidate: (file) => files.get(file),
  });
}

verify();
for (const file of [
  "scripts/prepare-wasm.mjs",
  ".github/workflows/deploy.yml",
  "scripts/maintenance/Containerfile.baseline",
  "test/integration/fixtures/maintenance/devnet/Move.toml",
]) {
  assert.throws(() => verify([], [file]), /Unauthorized candidate change/);
}
assert.throws(
  () =>
    verify([
      [
        "package.json",
        json({
          ...JSON.parse(candidate.get("package.json")),
          scripts: { build: "true" },
        }),
      ],
    ]),
  /Only package.json version/
);
assert.throws(
  () =>
    verify([
      [
        candidateManifestPath,
        json({ ...expected, image: "docker.io/library/rust:latest" }),
      ],
    ]),
  /independently reviewed inputs/
);
assert.throws(() =>
  verify([], [], { ...expected, image: "docker.io/library/rust:latest" })
);
const unpinnedLock = globalThis.structuredClone(npmLock);
delete unpinnedLock.packages["node_modules/component"].integrity;
assert.throws(
  () => verify([["package-lock.json", json(unpinnedLock)]]),
  /Only root npm lock versions/
);
assert.throws(
  () => verify([[cargoPath, Buffer.from("version = 3\n")]]),
  /Frozen Cargo lock changed/
);
assertCandidateOverrides({ SUI_VERSION: expected.sui.version }, expected);
assert.throws(
  () => assertCandidateOverrides({ SUI_COMMIT: "0".repeat(40) }, expected),
  /Conflicting.*SUI_COMMIT/
);
assert.throws(
  () => assertCandidateOverrides({ SUI_WASM_FASTCRYPTO_REV: "main" }, expected),
  /unapproved override/
);

const runtime = {
  patchState: {
    sui: { ...expected.sui, resolvedCommit: expected.sui.commit },
    frozenLockSha256: digest(cargo),
  },
  cliVersion: "sui 1.71.1-aaaaaaaaaaaa",
  versions: { lite: "1.71.1", full: "1.71.1", verification: "1.71.1" },
};
assertCandidateRuntime(runtime, expected);
assert.throws(
  () =>
    assertCandidateRuntime(
      { ...runtime, cliVersion: "sui 1.71.1-bbbbbbbbbbbb" },
      expected
    ),
  /Wrong official CLI/
);
assert.throws(
  () =>
    assertCandidateRuntime(
      { ...runtime, versions: { ...runtime.versions, verification: "1.71.0" } },
      expected
    ),
  /Wrong verification WASM/
);

const root = await fs.mkdtemp(path.join(tmpdir(), "sui-frozen-lock-"));
try {
  const file = path.join(root, "Cargo.lock");
  await fs.writeFile(file, cargo);
  const env = {
    SUI_WASM_FROZEN_LOCK: file,
    SUI_WASM_FROZEN_LOCK_SHA256: digest(cargo),
  };
  assert.equal((await readFrozenCargoLock(env)).digest, digest(cargo));
  await assertEffectiveCargoLock(file, env.SUI_WASM_FROZEN_LOCK_SHA256);
  await fs.appendFile(file, "\n# unexpected change\n");
  await assert.rejects(readFrozenCargoLock(env), /does not match/);
  await assert.rejects(
    assertEffectiveCargoLock(file, env.SUI_WASM_FROZEN_LOCK_SHA256),
    /differs/
  );
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
console.log(
  "[OK] approved candidate fields, frozen locks and runtime identity"
);
