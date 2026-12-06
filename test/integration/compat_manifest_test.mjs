import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadCompatManifest } from "../../scripts/wasm/compat-manifest.mjs";
import {
  assertPreparedWorkspace,
  createWasmBuildContext,
} from "../../scripts/wasm/context.mjs";
import {
  cleanStrippedCargoArraySeparators,
  redirectHollowDependency,
} from "../../scripts/wasm/hollow-dependency.mjs";

const membersAfterStripping = `[workspace]
members = [
  "crates/kept",
  ,
  # "historical-versions/$CUT/crates/move-vm-types",
]

# Shared dependencies
[workspace.dependencies]
`;
assert.equal(
  cleanStrippedCargoArraySeparators(membersAfterStripping),
  membersAfterStripping.replace("\n  ,\n", "\n"),
  "Do not fold a workspace closing bracket into an upstream comment"
);

const stubPath = "/stubs/tokio-stream-hollow-stub";
const upstreamDependency = `
[features]
testing = ["dep:tokio-stream"]

[dependencies]
tokio-stream = { workspace = true, optional = true }

[dev-dependencies]
tokio-stream.workspace = true
`;
assert.equal(
  redirectHollowDependency(upstreamDependency, "tokio-stream", stubPath),
  upstreamDependency.replace(
    "{ workspace = true, optional = true }",
    `{ path = "${stubPath}", default-features = false, optional = true }`
  )
);
assert.equal(
  redirectHollowDependency('tokio-stream = "0.1"', "tokio-stream", stubPath),
  `tokio-stream = { path = "${stubPath}", default-features = false }`
);

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const compatDir = path.join(repoRoot, "scripts/compat");
const context = createWasmBuildContext();
const sourceRoot = context.suiBuildConfig.sourceDir;

const manifest = await loadCompatManifest(compatDir);
const stubbed = new Set(Object.keys(manifest.stubTemplates));
const empty = new Set(manifest.emptyStubCrates);

for (const crate of manifest.offendingCrates) {
  if (!stubbed.has(crate) && !empty.has(crate)) {
    throw new Error(`Offending crate is not explicitly covered: ${crate}`);
  }
}

const testRunnerPatch = await fs.readFile(
  path.join(compatDir, manifest.filePatches.moveUnitTestRunner),
  "utf8"
);
if (testRunnerPatch.includes("DEBUG:")) {
  throw new Error("move-unit-test runner patch must not contain DEBUG output");
}

const prepareScript = await fs.readFile(
  path.join(repoRoot, "scripts/prepare-wasm.mjs"),
  "utf8"
);
if (prepareScript.includes("falling back to empty stub")) {
  throw new Error("prepare-wasm must not silently fall back to empty stubs");
}
if (prepareScript.includes("contains debug prints")) {
  throw new Error("prepare-wasm must not validate patches by debug strings");
}

async function pathExists(filePath) {
  return Boolean(await fs.stat(filePath).catch(() => false));
}

const upstreamMetrics = path.join(
  sourceRoot,
  "crates/mysten-metrics/src/lib.rs"
);
if (await pathExists(upstreamMetrics)) {
  const compatMetrics = path.join(
    compatDir,
    `${manifest.stubTemplates["mysten-metrics"]}.rs`
  );
  const signature = /^pub fn get_metrics\(\) -> [^{\n]+/m;
  const expected = (await fs.readFile(upstreamMetrics, "utf8"))
    .match(signature)?.[0]
    .trim();
  assert.ok(expected, "Pinned Sui must expose mysten_metrics::get_metrics");
  assert.equal(
    (await fs.readFile(compatMetrics, "utf8")).match(signature)?.[0].trim(),
    expected,
    "The metrics stub must match the pinned get_metrics signature"
  );
}

function exportedPublicFunctions(source) {
  return [...source.matchAll(/^pub fn ([A-Za-z0-9_]+)/gm)].map(
    (match) => match[1]
  );
}

const rangeproofsPath =
  "sui-execution/latest/sui-move-natives/src/crypto/rangeproofs.rs";
const upstreamRangeproofs = path.join(sourceRoot, rangeproofsPath);
const upstreamFastcryptoRev = process.env.SUI_WASM_FASTCRYPTO_REV;
if (upstreamFastcryptoRev) {
  assert.match(upstreamFastcryptoRev, /^[0-9a-f]{40}$/);
  assert.ok(
    manifest.modernCompilerCommits.includes(context.suiVersion.commit),
    "Upstream Fastcrypto mode needs an explicitly reviewed Sui commit"
  );
  const prepared = await assertPreparedWorkspace(context);
  assert.equal(prepared.sui.resolvedCommit, context.suiVersion.commit);
  const vendor = path.join(context.generatedVendorDir, "fastcrypto");
  const actualRevision = execFileSync(
    "git",
    ["-C", vendor, "rev-parse", "HEAD"],
    {
      encoding: "utf8",
      timeout: 15_000,
    }
  ).trim();
  assert.equal(
    actualRevision,
    upstreamFastcryptoRev,
    "Wrong vendored Fastcrypto revision"
  );
  // The reviewed upstream mode must retain the selected native, not use an old stub.
  if (await pathExists(upstreamRangeproofs)) {
    assert.deepEqual(
      await fs.readFile(path.join(context.suiWorkDir, rangeproofsPath)),
      await fs.readFile(upstreamRangeproofs),
      "Upstream Fastcrypto mode changed the selected rangeproofs native"
    );
  }
} else if (await pathExists(upstreamRangeproofs)) {
  const rangeproofsPatch = manifest.filePatches.rangeproofs;
  if (!rangeproofsPatch) {
    throw new Error(
      "Active compat manifest must declare filePatches.rangeproofs when pinned Sui source contains crypto/rangeproofs.rs"
    );
  }

  const [upstreamSource, compatSource] = await Promise.all([
    fs.readFile(upstreamRangeproofs, "utf8"),
    fs.readFile(path.join(compatDir, rangeproofsPatch), "utf8"),
  ]);
  for (const fnName of exportedPublicFunctions(upstreamSource)) {
    if (!compatSource.includes(`pub fn ${fnName}`)) {
      throw new Error(
        `rangeproofs compat patch is missing upstream public native function ${fnName}`
      );
    }
  }
  if (
    upstreamSource.includes("pub struct BulletproofsCostParams") &&
    !compatSource.includes("pub struct BulletproofsCostParams")
  ) {
    throw new Error(
      "rangeproofs compat patch is missing upstream BulletproofsCostParams"
    );
  }
}

console.log("[OK] compat manifest has explicit stub coverage");
