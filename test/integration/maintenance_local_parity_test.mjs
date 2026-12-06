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
import { readMovePackageFiles, resolveSuiCli } from "./parity_helpers.mjs";

const context = createWasmBuildContext([]);
const { sourceDir } = context.suiBuildConfig;
const { commit, version, tag } = context.suiVersion;
const lane = process.argv[2];
const fixture = {
  mainnet: {
    id: "basics",
    tag: "mainnet-v1.71.1",
    commit: "2f5992f189cd24445cd010ccf0aa7ff418ff93b1",
    source: path.join(sourceDir, "examples/move/basics"),
    root: "examples/move/basics",
    dependencies: ["move-stdlib", "sui-framework"],
  },
  devnet: {
    id: "devnet-probe",
    tag: "devnet-v1.71.0",
    commit: "a3cc4467c9de48410a01fc2b6f3c1bff48780e5f",
    source: path.join(
      context.repoRoot,
      "test/integration/fixtures/maintenance/devnet"
    ),
    root: "devnet_probe",
    dependencies: ["move-stdlib"],
  },
}[lane];
assert.ok(fixture, "Select the mainnet or devnet local fixture");
const framework = "crates/sui-framework/packages";
const candidate = await assertReviewedFixtures(
  process.env.SUI_MAINTENANCE_FIXTURE_MANIFEST,
  {
    lane,
    sui: context.suiVersion,
    roots: {
      [fixture.id]: fixture.source,
      ...Object.fromEntries(
        fixture.dependencies.map((name) => [
          name,
          path.join(sourceDir, framework, name),
        ])
      ),
    },
  }
);
if (!candidate) {
  assert.equal(tag, fixture.tag, `Select the reviewed ${lane} fixture pin`);
  assert.equal(commit, fixture.commit);
}
const prepared = await assertPreparedWorkspace(context);
assert.equal(prepared.sui.resolvedCommit, commit);
const checkout = spawnSync("git", ["-C", sourceDir, "rev-parse", "HEAD"], {
  encoding: "utf8",
});
assert.equal(checkout.status, 0, checkout.stderr);
assert.equal(checkout.stdout.trim(), commit);
const sourceStatus = spawnSync(
  "git",
  ["-C", sourceDir, "status", "--porcelain", "--untracked-files=all"],
  { encoding: "utf8" }
);
assert.equal(sourceStatus.status, 0, sourceStatus.stderr);
assert.equal(
  sourceStatus.stdout,
  "",
  "Use a pristine upstream source checkout"
);

const cli = resolveSuiCli(process.env.SUI_CLI || "sui");
const workspace = await fs.mkdtemp(path.join(tmpdir(), `sui-${lane}-parity-`));
const home = path.join(workspace, "home");
const root = path.join(workspace, fixture.root);
const depDirs = fixture.dependencies.map((name) =>
  path.join(workspace, framework, name)
);

function runCli(args) {
  const result = spawnSync(cli, args, {
    cwd: workspace,
    env: {
      ...process.env,
      HOME: home,
      SUI_CONFIG_DIR: path.join(home, ".sui/sui_config"),
      MOVE_HOME: path.join(home, ".move"),
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
    timeout: 180_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return stripVTControlCharacters(result.stdout);
}

const runnerStart = "Running Move unit tests";
try {
  await fs.mkdir(home, { mode: 0o700 });
  const cliVersion = runCli(["--version"]).trim();
  const [product, identity] = cliVersion.split(" ");
  const [cliRelease, cliCommit] = (identity || "").split("-");
  assert.equal(product, "sui");
  assert.equal(cliRelease, version);
  assert.match(cliCommit, /^[0-9a-f]{12,40}$/);
  assert.ok(commit.startsWith(cliCommit), `Wrong selected CLI: ${cliVersion}`);

  await fs.cp(fixture.source, root, {
    recursive: true,
  });
  for (const dir of depDirs) {
    await fs.cp(path.join(sourceDir, path.relative(workspace, dir)), dir, {
      recursive: true,
    });
  }
  const files = await readMovePackageFiles(root);
  assert.ok(!Object.hasOwn(files, "Move.lock"), "Fixture must generate a lock");
  const build = runCli([
    "move",
    "build",
    "-p",
    root,
    "--build-env",
    lane,
    "--dump-bytecode-as-base64",
    "--no-tree-shaking",
    "--no-lint",
    "--silence-warnings",
  ]);
  const jsonStart = build.lastIndexOf('{"modules"');
  assert.notEqual(jsonStart, -1, "CLI output did not contain a bytecode dump");
  const expected = JSON.parse(build.slice(jsonStart));
  const lockPath = path.join(root, "Move.lock");
  const expectedLock = await fs.readFile(lockPath, "utf8");
  const tests = runCli([
    "move",
    "test",
    "-p",
    root,
    "-e",
    lane,
    "--no-lint",
    "--silence-warnings",
  ]);
  const testStart = tests.indexOf(runnerStart);
  assert.notEqual(
    testStart,
    -1,
    "CLI output did not contain the root test run"
  );
  assert.equal(await fs.readFile(lockPath, "utf8"), expectedLock);

  const input = {
    files,
    network: lane,
    silenceWarnings: true,
    ansiColor: false,
    fetcher: {
      fetch() {
        throw new Error(
          `${lane} fixture must use only pinned local dependencies`
        );
      },
      fetchLocal(relativePath) {
        const dir = path.resolve(root, relativePath);
        assert.ok(
          depDirs.includes(dir),
          `Unexpected local fixture dependency: ${relativePath}`
        );
        return readMovePackageFiles(dir);
      },
    },
  };
  for (const profile of ["lite", "full"]) {
    const dir = path.join(context.distDir, profile);
    const api = await import(pathToFileURL(path.join(dir, "index.js")).href);
    const wasm = await fs.readFile(path.join(dir, "sui_move_wasm_bg.wasm"));
    assert.equal(await api.getPinnedSuiVersion({ wasm }), version);
    const result = await api.dumpMovePackage({ ...input, wasm });
    assert.ok(!result.error, result.error);
    assert.equal(result.environment, lane);
    assert.deepEqual(
      result.modules,
      expected.modules,
      `${profile}: ordered module bytes`
    );
    assert.deepEqual(
      result.dependencies,
      expected.dependencies,
      `${profile}: ordered dependencies`
    );
    assert.deepEqual(result.digest, expected.digest, `${profile}: digest`);
    assert.equal(result.moveLock, expectedLock, `${profile}: Move.lock`);
    const locked = await api.dumpMovePackage({
      ...input,
      files: { ...files, "Move.lock": expectedLock },
      wasm,
    });
    assert.ok(!locked.error, locked.error);
    assert.deepEqual(
      locked.modules,
      expected.modules,
      `${profile}: locked module bytes`
    );
    assert.equal(
      locked.moveLock,
      expectedLock,
      `${profile}: preserved Move.lock`
    );
    if (profile === "full") {
      const result = await api.testMovePackage({ ...input, wasm });
      assert.ok(!result.error, result.error);
      assert.equal(result.passed, true);
      assert.equal(result.output.trimEnd(), tests.slice(testStart).trimEnd());
    }
  }
  console.log(
    `[OK] ${lane} fixture dump, lockfile and full root tests match CLI`
  );
} finally {
  await fs.rm(workspace, { recursive: true, force: true });
}
