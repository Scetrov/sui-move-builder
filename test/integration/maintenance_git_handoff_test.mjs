import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  candidateManifestPath,
  currentLock,
  digest,
} from "../../scripts/maintenance/candidate-policy.mjs";
import { compatibilityTag } from "../../scripts/maintenance/handoff-policy.mjs";
import { runTrustedGit } from "../../scripts/maintenance/trusted-git.mjs";
import { verifyGitHandoff } from "../../scripts/maintenance/verify-git-handoff.mjs";

const scratch = await fs.mkdtemp(path.join(tmpdir(), "sui-handoff-git-"));
try {
  const keyring = path.join(scratch, "keys");
  const repo = path.join(scratch, "repo");
  await fs.mkdir(keyring, { mode: 0o700 });
  await fs.mkdir(repo, { mode: 0o700 });
  const env = {
    ...process.env,
    GNUPGHOME: keyring,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_COUNT: "0",
  };
  const exec = (name, args) =>
    execFileSync(name, args, {
      cwd: repo,
      env,
      encoding: "utf8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const gpg = exec("sh", ["-c", "command -v gpg"]);
  const git = (...args) => exec("git", args);
  exec(gpg, [
    "--batch",
    "--pinentry-mode",
    "loopback",
    "--passphrase",
    "",
    "--quick-generate-key",
    "Maintenance fixture <fixture@example.invalid>",
    "ed25519",
    "sign",
    "1d",
  ]);
  const fingerprint = exec(gpg, ["--batch", "--with-colons", "--list-keys"])
    .split("\n")
    .find((line) => line.startsWith("fpr:"))
    ?.split(":")[9];
  assert.match(fingerprint, /^[0-9A-F]{40}$/);
  const verifierKeyring = path.join(scratch, "verification-keys");
  await fs.mkdir(verifierKeyring, { mode: 0o700 });
  const publicKey = path.join(scratch, "verification-key.asc");
  await fs.writeFile(
    publicKey,
    exec(gpg, ["--batch", "--armor", "--export", fingerprint]) + "\n"
  );
  exec(gpg, ["--homedir", verifierKeyring, "--batch", "--import", publicKey]);
  assert.doesNotMatch(
    exec(gpg, [
      "--homedir",
      verifierKeyring,
      "--batch",
      "--with-colons",
      "--list-secret-keys",
    ]),
    /^sec:/m
  );
  git("init", "--quiet", "--initial-branch=reviewed");
  for (const [key, value] of [
    ["user.name", "Maintenance fixture"],
    ["user.email", "fixture@example.invalid"],
    ["user.signingkey", fingerprint],
    ["gpg.program", gpg],
  ])
    git("config", key, value);
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const writeJson = (file, value) =>
    fs.writeFile(path.join(repo, file), json(value));
  const sui = {
    version: "1.71.1",
    tag: "mainnet-v1.71.1",
    commit: "b".repeat(40),
  };
  const oldPackage = {
    name: "@fixture/builder",
    version: "1.0.0",
    scripts: { lint: "true" },
  };
  const npmLock = {
    name: oldPackage.name,
    version: oldPackage.version,
    lockfileVersion: 3,
    packages: { "": { name: oldPackage.name, version: oldPackage.version } },
  };
  await writeJson("package.json", oldPackage);
  await writeJson("package-lock.json", npmLock);
  await writeJson("sui-version.json", sui);
  git("add", ".");
  git("commit", "-S", "-qm", "test: reviewed fixture source");
  const baseCommit = git("rev-parse", "HEAD");
  const packageVersion = "1.0.1";
  npmLock.version = npmLock.packages[""].version = packageVersion;
  const cargo = "version = 4\n";
  const expected = {
    schemaVersion: 1,
    baseCommit,
    lane: "mainnet",
    sui,
    packageVersion,
    cli: {
      url: `https://github.com/MystenLabs/sui/releases/download/${sui.tag}/sui-${sui.tag}-ubuntu-x86_64.tgz`,
      sha256: "c".repeat(64),
    },
    image: `docker.io/library/rust@sha256:${"d".repeat(64)}`,
    rustVersion: "1.92",
    binaryenSha256: "e".repeat(64),
    npmLockSha256: digest(json(npmLock)),
    cargoLocks: { [currentLock]: digest(cargo) },
    fixtures: [{ id: "fixture", sha256: "f".repeat(64) }],
  };
  await fs.mkdir(path.join(repo, "maintenance-inputs/cargo"), {
    recursive: true,
  });
  await fs.writeFile(path.join(repo, currentLock), cargo);
  await writeJson(candidateManifestPath, expected);
  await writeJson("package-lock.json", npmLock);
  await writeJson("package.json", { ...oldPackage, version: packageVersion });
  git("add", ".");
  git("commit", "-S", "-qm", "test: frozen fixture candidate");
  const commit = git("rev-parse", "HEAD");
  const files = [
    {
      path: "package.json",
      sha256: digest(json({ ...oldPackage, version: packageVersion })),
    },
  ];
  const claim = {
    lane: "mainnet",
    commit,
    baseCommit,
    upstreamTag: sui.tag,
    upstreamCommit: sui.commit,
    packageName: oldPackage.name,
    packageVersion,
    files,
    contentSha256: digest(JSON.stringify(files)),
  };
  const receipt = path.join(scratch, "receipt.json");
  await fs.writeFile(receipt, json(claim));
  const tag = compatibilityTag(claim);
  git("tag", "-s", "-F", receipt, tag, commit);
  const event = {
    repositoryId: 123,
    headRepositoryId: 123,
    workflowId: 42,
    event: "push",
    conclusion: "success",
    headSha: commit,
  };
  const policy = {
    repositoryId: 123,
    signalWorkflowId: 42,
    reviewedBaseCommits: { mainnet: baseCommit },
    signingFingerprint: fingerprint,
    packageName: oldPackage.name,
  };
  const options = {
    repo,
    event,
    policy,
    expected,
    gpg,
    keyring: verifierKeyring,
  };
  const oldGlobal = process.env.GIT_CONFIG_GLOBAL;
  const globalFixture = path.join(scratch, "global-fixture");
  await fs.writeFile(globalFixture, "[fixture]\n\tmarker = untrusted\n");
  process.env.GIT_CONFIG_GLOBAL = globalFixture;
  try {
    assert.equal(
      runTrustedGit(repo, ["config", "--get", "fixture.marker"]).status,
      1,
      "Policy Git must ignore inherited global configuration"
    );
  } finally {
    if (oldGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = oldGlobal;
  }
  const handoff = verifyGitHandoff(options);
  assert.equal(handoff.tagObject, git("rev-parse", `refs/tags/${tag}`));
  assert.equal(handoff.commit, commit);
  assert.throws(
    () =>
      verifyGitHandoff({
        ...options,
        policy: { ...policy, signingFingerprint: "F".repeat(40) },
      }),
    /Wrong tag signing key/
  );
} finally {
  await fs.rm(scratch, { recursive: true, force: true });
}
console.log(
  "[OK] actual signed tag and candidate field-level approval in a disposable repo"
);
