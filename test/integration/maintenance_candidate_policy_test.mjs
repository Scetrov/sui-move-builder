import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertCandidateOverrides,
  assertCandidateRuntime,
  assertPublicVerifierLocks,
  candidateManifestPath,
  digest,
  verifyCandidateChanges,
} from "../../scripts/maintenance/candidate-policy.mjs";
import {
  assertReviewedFixtures,
  captureFixtureHashes,
} from "../../scripts/maintenance/fixture-evidence.mjs";
import {
  loadReviewedRecipes,
  selectReviewedRecipe,
} from "../../scripts/maintenance/reviewed-runner.mjs";
import {
  assertEffectiveCargoLock,
  readFrozenCargoLock,
} from "../../scripts/wasm/frozen-lock.mjs";
import { loadBytecodeVerifierManifest } from "../../scripts/verification/bytecode-verifier-manifest.mjs";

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
    json({ version: "1.71.1", tag: "mainnet-v1.71.1", commit: "a".repeat(40) }),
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
    paths: [
      ...new Set([
        ...[...files]
          .filter(([file, bytes]) => !base.get(file)?.equals(bytes))
          .map(([file]) => file),
        ...extraPaths,
      ]),
    ],
    readBase: (file) => base.get(file),
    readCandidate: (file) => files.get(file),
  });
}

verify();
const bumped = {
  ...expected,
  sui: { version: "1.72.0", tag: "mainnet-v1.72.0", commit: "0".repeat(40) },
  cli: {
    ...expected.cli,
    url: "https://github.com/MystenLabs/sui/releases/download/mainnet-v1.72.0/sui-mainnet-v1.72.0-ubuntu-x86_64.tgz",
  },
};
assert.throws(
  () =>
    verify(
      [
        [candidateManifestPath, json(bumped)],
        ["sui-version.json", json(bumped.sui)],
      ],
      [],
      bumped
    ),
  /Public lane Sui pin must match the reviewed base/
);
const devnetBump = {
  ...bumped,
  lane: "devnet",
  sui: { ...bumped.sui, tag: "devnet-v1.72.0" },
  cli: { ...bumped.cli, url: bumped.cli.url.replaceAll("mainnet", "devnet") },
  fixtures: [{ id: "devnet-probe", sha256: "f".repeat(64) }],
};
verify(
  [
    [candidateManifestPath, json(devnetBump)],
    ["sui-version.json", json(devnetBump.sui)],
  ],
  [],
  devnetBump
);
const release = { lane: expected.lane, ...expected.sui, cli: expected.cli };
const first = {
  candidate: "1".repeat(40),
  expected: { ...expected, packageVersion: "1.0.9" },
};
const second = {
  candidate: "2".repeat(40),
  expected: {
    ...expected,
    baseCommit: "9".repeat(40),
    packageVersion: "1.0.10",
  },
};
assert.equal(selectReviewedRecipe([first, second], release), second);
assert.equal(selectReviewedRecipe([second, first], release), second);
assert.equal(selectReviewedRecipe([first], release), first);
assert.equal(
  selectReviewedRecipe(
    [second, { ...second, candidate: "3".repeat(40) }],
    release
  ),
  undefined
);
assert.equal(
  selectReviewedRecipe([second], { ...release, commit: "4".repeat(40) }),
  undefined
);
const { manifest: verifierManifest } = loadBytecodeVerifierManifest();
const routedLocks = [
  cargoPath,
  "maintenance-inputs/cargo/sui-1.26.2.lock",
  "maintenance-inputs/cargo/sui-1.58.3-v6.lock",
];
assert.equal(
  assertPublicVerifierLocks(verifierManifest, routedLocks).length,
  2
);
assert.throws(
  () => assertPublicVerifierLocks(verifierManifest, routedLocks.slice(0, -1)),
  /must cover exactly/
);
assert.throws(
  () =>
    assertPublicVerifierLocks(verifierManifest, [
      ...routedLocks,
      "maintenance-inputs/cargo/sui-1.27.2-v6.lock",
    ]),
  /must cover exactly/
);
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

  const fixture = path.join(root, "fixture");
  const manifest = path.join(root, "reviewed-inputs.json");
  await fs.mkdir(fixture);
  const moveToml = path.join(fixture, "Move.toml");
  await fs.writeFile(moveToml, '[package]\nname = "Fixture"\n');
  const inputs = {
    lane: "mainnet",
    sui: expected.sui,
    roots: { basics: fixture },
  };
  const reviewed = {
    ...expected,
    fixtures: await captureFixtureHashes(inputs.roots),
  };
  await fs.writeFile(manifest, json(reviewed));
  assert.equal(await assertReviewedFixtures(undefined, inputs), false);
  assert.equal(await assertReviewedFixtures(manifest, inputs), true);
  await assert.rejects(
    assertReviewedFixtures(manifest, { ...inputs, lane: "devnet" }),
    /Wrong reviewed fixture lane/
  );
  await assert.rejects(
    assertReviewedFixtures(manifest, {
      ...inputs,
      sui: { ...inputs.sui, commit: "0".repeat(40) },
    }),
    /Wrong reviewed fixture Sui pin/
  );
  await fs.rename(moveToml, path.join(fixture, "Other.toml"));
  await assert.rejects(
    assertReviewedFixtures(manifest, inputs),
    /Reviewed fixture bytes or IDs differ/
  );
  await fs.rename(path.join(fixture, "Other.toml"), moveToml);
  await fs.appendFile(moveToml, "# unexpected fixture bytes\n");
  await assert.rejects(
    assertReviewedFixtures(manifest, inputs),
    /Reviewed fixture bytes or IDs differ/
  );
  const testnet = {
    ...expected,
    lane: "testnet",
    baseCommit: "c".repeat(40),
    sui: { ...expected.sui, tag: "testnet-v1.71.1" },
    cli: {
      ...expected.cli,
      url: expected.cli.url.replaceAll("mainnet", "testnet"),
    },
  };
  const recipeConfig = {
    schemaVersion: 2,
    baseCommits: { mainnet: expected.baseCommit, testnet: testnet.baseCommit },
    recipes: [
      { candidate: "1".repeat(40), expected },
      { candidate: "3".repeat(40), expected: testnet },
    ],
  };
  const configFile = path.join(root, "reviewed-recipes.json");
  await fs.writeFile(configFile, json(recipeConfig));
  assert.deepEqual(
    (await loadReviewedRecipes(root)).recipes,
    recipeConfig.recipes
  );
  recipeConfig.baseCommits.mainnet = [
    expected.baseCommit,
    second.expected.baseCommit,
  ];
  recipeConfig.recipes.push(second);
  await fs.writeFile(configFile, json(recipeConfig));
  const { recipes } = await loadReviewedRecipes(root);
  assert.deepEqual(selectReviewedRecipe(recipes, release), second);
  assert.deepEqual(
    selectReviewedRecipe(
      recipes.filter(({ candidate }) => candidate === first.candidate),
      release
    ),
    recipeConfig.recipes[0]
  );
  recipeConfig.recipes[1].expected.baseCommit = second.expected.baseCommit;
  await fs.writeFile(configFile, json(recipeConfig));
  await assert.rejects(
    loadReviewedRecipes(root),
    /outside the reviewed recipe/
  );

  await fs.symlink(file, path.join(fixture, "linked.toml"));
  await assert.rejects(
    assertReviewedFixtures(manifest, inputs),
    /Not a regular fixture file/
  );
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
console.log(
  "[OK] approved candidate fields, frozen locks, runtime and fixture identity"
);
