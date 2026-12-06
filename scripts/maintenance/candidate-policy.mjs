import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { bytecodeVersionRouteCandidates } from "../verification/bytecode-verifier-manifest.mjs";
import { runTrustedGit } from "./trusted-git.mjs";

export const candidateManifestPath = "maintenance-inputs/manifest.json";
export const currentLock = "maintenance-inputs/cargo/current.lock";
const cargoLockPath = /^maintenance-inputs\/cargo\/[a-z0-9][a-z0-9.-]*\.lock$/;
const fullCommit = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;
const exactVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function comparePackageVersions(left, right) {
  assert.match(left, exactVersion);
  assert.match(right, exactVersion);
  const rightParts = right.split(".").map(BigInt);
  for (const [i, part] of left.split(".").map(BigInt).entries()) {
    if (part !== rightParts[i]) return part > rightParts[i] ? 1 : -1;
  }
  return 0;
}

function canonicalJson(bytes, label) {
  const text = bytes.toString("utf8");
  const value = JSON.parse(text);
  assert.equal(
    text,
    `${JSON.stringify(value, null, 2)}\n`,
    `${label}: noncanonical JSON`
  );
  return value;
}

export function assertReviewedInputs(expected) {
  assert.equal(expected.schemaVersion, 1);
  assert.match(expected.baseCommit, fullCommit);
  assert.ok(
    ["mainnet", "testnet", "devnet"].includes(expected.lane),
    "Invalid lane"
  );
  assert.deepEqual(Object.keys(expected.sui).sort(), [
    "commit",
    "tag",
    "version",
  ]);
  assert.match(expected.sui.version, exactVersion);
  assert.match(expected.sui.commit, fullCommit);
  assert.equal(expected.sui.tag, `${expected.lane}-v${expected.sui.version}`);
  assert.match(expected.packageVersion, exactVersion);
  assert.match(
    expected.image,
    /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::[0-9]+)?\/[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/
  );
  assert.match(expected.cli.sha256, sha256);
  const asset = `sui-${expected.sui.tag}-ubuntu-x86_64.tgz`;
  assert.equal(
    expected.cli.url,
    `https://github.com/MystenLabs/sui/releases/download/${expected.sui.tag}/${asset}`
  );
  assert.match(expected.rustVersion, /^\d+\.\d+(?:\.\d+)?$/);
  assert.match(expected.binaryenSha256, sha256);
  assert.match(expected.npmLockSha256, sha256);
  assert.ok(
    Array.isArray(expected.fixtures) && expected.fixtures.length > 0,
    "Missing reviewed fixtures"
  );
  for (const fixture of expected.fixtures) {
    assert.match(fixture.id, /^[a-z0-9][a-z0-9-]*$/);
    assert.match(fixture.sha256, sha256);
  }
  assert.ok(
    Object.hasOwn(expected.cargoLocks, currentLock),
    "Missing current Cargo lock input"
  );
  for (const [file, hash] of Object.entries(expected.cargoLocks)) {
    assert.match(file, cargoLockPath);
    assert.match(hash, sha256);
  }
}

export function assertReviewedBase(baseCommit, lane, baseCommits) {
  assert.ok(
    baseCommits && Object.hasOwn(baseCommits, lane),
    `No reviewed base for ${lane}`
  );
  const bases = Array.isArray(baseCommits[lane])
    ? baseCommits[lane]
    : [baseCommits[lane]];
  assert.ok(
    bases.length > 0 &&
      bases.length <= 24 &&
      bases.every(
        (base) => typeof base === "string" && fullCommit.test(base)
      ) &&
      new Set(bases).size === bases.length,
    `Invalid reviewed bases for ${lane}`
  );
  assert.ok(
    bases.includes(baseCommit),
    "Candidate is outside the reviewed recipe"
  );
}

export function assertPublicVerifierLocks(manifest, lockPaths) {
  const routes = Object.values(manifest.bytecodeVersions)
    .flatMap(bytecodeVersionRouteCandidates)
    .filter(({ verifier }) => manifest.verifiers[verifier].status === "legacy");
  const required = new Set([
    currentLock,
    ...routes.map(
      ({ verifier }) => `maintenance-inputs/cargo/${verifier}.lock`
    ),
  ]);
  assert.deepEqual(
    new Set(lockPaths),
    required,
    "Public candidate Cargo locks must cover exactly the current workspace and bundled legacy verifiers"
  );
  return routes;
}

// The expected values come from the reviewed recipe and verified upstream release,
// not the candidate branch. Compare parsed values, not a list of filenames alone.
export function verifyCandidateChanges({
  expected,
  paths,
  readBase,
  readCandidate,
}) {
  assertReviewedInputs(expected);
  const pin = canonicalJson(readBase("sui-version.json"), "base Sui pin");
  const selectedPin = { ...pin, ...expected.sui };
  if (expected.lane !== "devnet") {
    assert.deepEqual(
      selectedPin,
      pin,
      "Public lane Sui pin must match the reviewed base"
    );
  }
  const allowed = new Set([
    ...(expected.lane === "devnet" ? ["sui-version.json"] : []),
    "package.json",
    "package-lock.json",
    candidateManifestPath,
    ...Object.keys(expected.cargoLocks),
  ]);
  for (const file of paths) {
    assert.ok(allowed.has(file), `Unauthorized candidate change: ${file}`);
  }

  assert.deepEqual(
    canonicalJson(readCandidate(candidateManifestPath), candidateManifestPath),
    expected,
    "Candidate manifest must match independently reviewed inputs"
  );
  assert.deepEqual(
    canonicalJson(readCandidate("sui-version.json"), "candidate Sui pin"),
    selectedPin,
    "Unauthorized Sui pin fields"
  );
  const basePackage = canonicalJson(
    readBase("package.json"),
    "base package manifest"
  );
  assert.deepEqual(
    canonicalJson(readCandidate("package.json"), "candidate package manifest"),
    { ...basePackage, version: expected.packageVersion },
    "Only package.json version may change"
  );
  const baseNpmLock = canonicalJson(
    readBase("package-lock.json"),
    "base npm lock"
  );
  const candidateNpmLock = readCandidate("package-lock.json");
  baseNpmLock.version = expected.packageVersion;
  baseNpmLock.packages[""].version = expected.packageVersion;
  assert.deepEqual(
    canonicalJson(candidateNpmLock, "candidate npm lock"),
    baseNpmLock,
    "Only root npm lock versions may change"
  );
  assert.equal(
    digest(candidateNpmLock),
    expected.npmLockSha256,
    "Wrong npm lock SHA-256"
  );

  for (const [file, hash] of Object.entries(expected.cargoLocks)) {
    assert.equal(
      digest(readCandidate(file)),
      hash,
      `Frozen Cargo lock changed: ${file}`
    );
  }
}

export function verifyGitCandidate(repo, candidate, expected) {
  assertReviewedInputs(expected);
  assert.match(candidate, fullCommit);
  const git = (args) => {
    const result = runTrustedGit(repo, args);
    assert.equal(result.status, 0, `Git candidate ${args[0]} failed`);
    return result.stdout;
  };
  const base = expected.baseCommit;
  for (const commit of [base, candidate]) {
    assert.equal(git(["cat-file", "-t", commit]).toString().trim(), "commit");
  }
  git(["merge-base", "--is-ancestor", base, candidate]);
  const paths = git([
    "diff",
    "--no-renames",
    "--no-ext-diff",
    "--name-only",
    "-z",
    base,
    candidate,
    "--",
  ])
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  function read(commit, file) {
    const blob = git(["ls-tree", commit, "--", file]).toString("utf8");
    assert.match(
      blob,
      /^100644 blob [0-9a-f]+\t[^\n]+\n$/,
      `Expected regular file at ${file}`
    );
    return git(["show", `${commit}:${file}`]);
  }
  verifyCandidateChanges({
    expected,
    paths,
    readBase: (file) => read(base, file),
    readCandidate: (file) => read(candidate, file),
  });
}

export function assertCandidateOverrides(
  env,
  expected,
  approvedOverrides = {}
) {
  const required = {
    SUI_VERSION: expected.sui.version,
    SUI_TAG: expected.sui.tag,
    SUI_COMMIT: expected.sui.commit,
  };
  for (const [name, value] of Object.entries(env)) {
    if (
      !/^SUI_(?:VERSION$|TAG$|COMMIT$|WASM_|REPO_URL$|COMPAT_DIR$)/.test(name)
    )
      continue;
    const allowed = Object.hasOwn(required, name)
      ? required[name]
      : approvedOverrides[name];
    assert.equal(value, allowed, `Conflicting or unapproved override: ${name}`);
  }
}

export function assertCandidateRuntime(
  { patchState, cliVersion, versions },
  expected
) {
  assert.equal(
    patchState.sui.resolvedCommit,
    expected.sui.commit,
    "Wrong prepared commit"
  );
  for (const name of ["version", "tag", "commit"]) {
    assert.equal(
      patchState.sui[name],
      expected.sui[name],
      `Wrong prepared ${name}`
    );
  }
  assert.equal(
    patchState.frozenLockSha256,
    expected.cargoLocks[currentLock],
    "Wrong prepared lock"
  );
  const match = /^sui ([0-9.]+)-([0-9a-f]{12,40})$/.exec(cliVersion.trim());
  assert.ok(
    match &&
      match[1] === expected.sui.version &&
      expected.sui.commit.startsWith(match[2]),
    "Wrong official CLI identity"
  );
  for (const profile of ["lite", "full", "verification"]) {
    assert.equal(
      versions[profile],
      expected.sui.version,
      `Wrong ${profile} WASM version`
    );
  }
}
