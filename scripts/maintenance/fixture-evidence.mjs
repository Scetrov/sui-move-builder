import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { assertReviewedInputs, digest } from "./candidate-policy.mjs";

async function fixtureDigest(directory) {
  assert.ok((await fs.lstat(directory)).isDirectory(), "Invalid fixture root");
  const entries = [];
  async function visit(relative) {
    const dir = path.join(directory, relative);
    for (const name of (await fs.readdir(dir)).sort()) {
      const entry = path.posix.join(relative, name);
      const file = path.join(directory, entry);
      const info = await fs.lstat(file);
      if (info.isDirectory()) {
        entries.push([entry, "directory"]);
        await visit(entry);
      } else {
        assert.ok(info.isFile(), `Not a regular fixture file: ${entry}`);
        entries.push([entry, digest(await fs.readFile(file))]);
      }
    }
  }
  await visit("");
  assert.ok(entries.length > 0, "Empty fixture tree");
  return digest(JSON.stringify(entries));
}

// A reviewed fixture identity binds the paths and bytes actually handed to CLI
// and WASM, without including checkout location, mtime or Git metadata.
export async function captureFixtureHashes(roots) {
  const fixtures = [];
  for (const id of Object.keys(roots).sort()) {
    fixtures.push({ id, sha256: await fixtureDigest(roots[id]) });
  }
  return fixtures;
}

export async function assertReviewedFixtures(
  manifestPath,
  { lane, sui, roots }
) {
  if (manifestPath === undefined) return false;
  assert.ok(
    path.isAbsolute(manifestPath),
    "Expected an absolute reviewed manifest path"
  );
  const expected = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  assertReviewedInputs(expected);
  assert.equal(expected.lane, lane, "Wrong reviewed fixture lane");
  const { version, tag, commit } = sui;
  assert.deepEqual(
    expected.sui,
    { version, tag, commit },
    "Wrong reviewed fixture Sui pin"
  );
  const actual = await captureFixtureHashes(roots);
  const byId = new Map(expected.fixtures.map(({ id, sha256 }) => [id, sha256]));
  assert.equal(
    byId.size,
    expected.fixtures.length,
    "Duplicate reviewed fixture IDs"
  );
  assert.deepEqual(
    new Map(actual.map(({ id, sha256 }) => [id, sha256])),
    byId,
    "Reviewed fixture bytes or IDs differ"
  );
  return true;
}
