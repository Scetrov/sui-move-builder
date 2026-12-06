import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { assertReviewedFixtures } from "../../scripts/maintenance/fixture-evidence.mjs";
import {
  assertPreparedWorkspace,
  createWasmBuildContext,
} from "../../scripts/wasm/context.mjs";
import {
  LocalSuiFetcher,
  readMovePackageFiles,
  resolveSuiCli,
} from "./parity_helpers.mjs";

const context = createWasmBuildContext();
const { version: suiVersion, tag, commit } = context.suiVersion;
const worldRev = "e1fc7a717326bc921351b5a0380367208fa8c964";
const frameworkRev = "2a0becb2fcc6989e492981104af67f62f2c9511a";
const fixtures = path.resolve(
  process.env.SUI_MAINTENANCE_FIXTURES_DIR ||
    path.join(context.suiBuildConfig.buildWorkspaceDir, "fixtures")
);
const world = path.join(fixtures, "world");
const framework = path.join(fixtures, "framework");
const candidate = await assertReviewedFixtures(
  process.env.SUI_MAINTENANCE_FIXTURE_MANIFEST,
  {
    lane: "testnet",
    sui: context.suiVersion,
    roots: {
      "world-contracts": path.join(world, "contracts"),
      "world-framework": path.join(framework, "crates/sui-framework/packages"),
    },
  }
);
if (!candidate) {
  assert.equal(tag, "testnet-v1.85.2");
  assert.equal(commit, "e36218779b8cae73cd5cd3bb07d7eef899385fa1");
}
assert.equal(
  (await assertPreparedWorkspace(context)).sui.resolvedCommit,
  commit
);
for (const [directory, revision] of [
  [world, worldRev],
  [framework, frameworkRev],
]) {
  for (const [args, expected] of [
    [["rev-parse", "HEAD"], revision],
    [["status", "--porcelain", "--untracked-files=all"], ""],
  ]) {
    const git = spawnSync("git", ["-C", directory, ...args], {
      encoding: "utf8",
    });
    assert.equal(git.status, 0, git.stderr);
    assert.equal(git.stdout.trim(), expected, directory);
  }
}

const cli = resolveSuiCli(process.env.SUI_CLI || "sui");
const scratch = await fs.mkdtemp(path.join(tmpdir(), "sui-world-parity-"));
const home = path.join(scratch, "home");
const contracts = path.join(scratch, "contracts");
const frameworkFetcher = new LocalSuiFetcher({
  sourceDir: framework,
  commit: frameworkRev,
  tag: frameworkRev,
});
const fetcher = {
  fetch: frameworkFetcher.fetch.bind(frameworkFetcher),
  fetchFile: frameworkFetcher.fetchFile.bind(frameworkFetcher),
  getResolvedSha: frameworkFetcher.getResolvedSha.bind(frameworkFetcher),
  fetchLocal(relativePath) {
    assert.match(relativePath, /^\.\.\/(core|creation|power|variant)$/);
    return readMovePackageFiles(
      path.join(contracts, path.basename(relativePath))
    );
  },
};

function cliRun(args) {
  const result = spawnSync(cli, args, {
    cwd: scratch,
    env: {
      ...process.env,
      HOME: home,
      SUI_CONFIG_DIR: path.join(home, ".sui", "sui_config"),
      MOVE_HOME: path.join(home, ".move"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${pathToFileURL(framework).href}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/MystenLabs/sui.git",
      GIT_ALLOW_PROTOCOL: "file",
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
    timeout: 180_000,
  });
  if (result.error) throw result.error;
  return result;
}

function nativeDump(name, withUnpublishedDependencies) {
  return cliRun([
    "move",
    "build",
    "-p",
    path.join(contracts, name),
    "--build-env",
    "testnet",
    "--dump-bytecode-as-base64",
    "--no-tree-shaking",
    "--no-lint",
    "--silence-warnings",
    ...(withUnpublishedDependencies ? ["--with-unpublished-dependencies"] : []),
  ]);
}

try {
  await fs.mkdir(home, { mode: 0o700 });
  await fs.cp(path.join(world, "contracts"), contracts, { recursive: true });
  const version = cliRun(["--version"]);
  assert.equal(version.status, 0, version.stderr);
  const identity = /^sui ([0-9.]+)-([0-9a-f]{12,40})$/.exec(
    version.stdout.trim()
  );
  assert.ok(
    identity && identity[1] === suiVersion && commit.startsWith(identity[2]),
    "Wrong selected testnet CLI"
  );

  const nativeRejection = nativeDump("inventory", false);
  assert.equal(
    nativeRejection.status,
    1,
    "CLI must reject unflagged inventory"
  );
  // Sui can print command errors to stdout alongside private CLI initialization.
  const rejectionLine = `${nativeRejection.stdout}\n${nativeRejection.stderr}`
    .split("\n")
    .find((line) => /Unpublished dependencies:/i.test(line));
  assert.ok(rejectionLine, "CLI must report an unpublished-dependency error");
  for (const name of ["core", "creation", "power", "variant"]) {
    assert.match(rejectionLine, new RegExp(`\\b${name}\\b`));
  }
  const builds = [];
  for (const [name, withUnpublishedDependencies] of [
    ["currency", false],
    ["core", false],
    ["inventory", true],
  ]) {
    const dir = path.join(contracts, name);
    const files = await readMovePackageFiles(dir);
    const native = nativeDump(name, withUnpublishedDependencies);
    assert.equal(native.status, 0, native.stderr);
    const jsonStart = native.stdout.lastIndexOf('{"modules"');
    assert.notEqual(jsonStart, -1, `${name}: missing CLI bytecode dump`);
    const expected = JSON.parse(native.stdout.slice(jsonStart));
    const lock = await fs.readFile(path.join(dir, "Move.lock"), "utf8");
    assert.equal(lock, files["Move.lock"], `${name}: CLI preserves lock`);
    builds.push({ name, files, withUnpublishedDependencies, expected, lock });
  }

  const nativeTests = cliRun([
    "move",
    "test",
    "-p",
    path.join(contracts, "core"),
    "-e",
    "testnet",
    "--no-lint",
    "--silence-warnings",
    "--threads",
    "1",
  ]);
  assert.equal(nativeTests.status, 0, nativeTests.stderr);
  const runnerStart = "Running Move unit tests";
  const nativeOutput = stripVTControlCharacters(nativeTests.stdout);
  const testStart = nativeOutput.indexOf(runnerStart);
  assert.notEqual(testStart, -1, "Missing CLI root test output");
  const core = builds.find(({ name }) => name === "core");
  assert.equal(
    await fs.readFile(path.join(contracts, "core", "Move.lock"), "utf8"),
    core.lock
  );

  const failures = [];
  async function check(label, run) {
    try {
      await run();
      console.log(`[OK] ${label}`);
    } catch (error) {
      failures.push(error);
      console.error(`[FAIL] ${label}: ${error.message.split("\n")[0]}`);
    }
  }
  for (const profile of ["lite", "full", "verification"]) {
    const dir = path.join(context.distDir, profile);
    const api = await import(pathToFileURL(path.join(dir, "index.js")).href);
    const wasm = await fs.readFile(path.join(dir, "sui_move_wasm_bg.wasm"));
    assert.equal(await api.getPinnedSuiVersion({ wasm }), suiVersion);
    if (profile === "verification") continue;
    const input = {
      wasm,
      network: "testnet",
      silenceWarnings: true,
      ansiColor: false,
      fetcher,
    };
    for (const {
      name,
      files,
      withUnpublishedDependencies,
      expected,
      lock,
    } of builds) {
      await check(`${profile} ${name} dump and lock`, async () => {
        const result = await api.dumpMovePackage({
          ...input,
          files,
          withUnpublishedDependencies,
        });
        assert.ok(!result.error, result.error);
        assert.equal(result.environment, "testnet");
        assert.equal(
          result.modules.length,
          expected.modules.length,
          "Ordered module count"
        );
        assert.deepEqual(
          result.modules,
          expected.modules,
          "Ordered module bytes"
        );
        assert.deepEqual(
          result.dependencies,
          expected.dependencies,
          "Ordered dependency IDs"
        );
        assert.deepEqual(result.digest, expected.digest, "Digest");
        assert.equal(result.moveLock, lock, "Move.lock bytes");
      });
    }
    await check(
      `${profile} inventory dependency-policy rejection`,
      async () => {
        const result = await api.dumpMovePackage({
          ...input,
          files: builds.find(({ name }) => name === "inventory").files,
        });
        assert.ok(result.error, "WASM accepted unflagged inventory");
        assert.match(result.error, /unpublished/i);
      }
    );
    if (profile === "full") {
      await check("full core root tests", async () => {
        const result = await api.testMovePackage({
          ...input,
          files: core.files,
        });
        assert.ok(!result.error, result.error);
        assert.equal(result.passed, true, result.output);
        assert.equal(
          result.output.trimEnd(),
          nativeOutput.slice(testStart).trimEnd()
        );
      });
    }
  }
  assert.equal(
    failures.length,
    0,
    `${failures.length} testnet parity comparisons failed`
  );
} finally {
  await fs.rm(scratch, { recursive: true, force: true });
}
