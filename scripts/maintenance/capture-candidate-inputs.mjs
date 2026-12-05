import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import {
  assertPublicVerifierLocks,
  assertReviewedInputs,
  candidateManifestPath,
  digest,
} from "./candidate-policy.mjs";
import { loadBytecodeVerifierManifest } from "../verification/bytecode-verifier-manifest.mjs";

async function fileDigest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

// Call from a trusted checkout after resolving and running every selected profile.
// Approved pins and workspace locations are supervisor inputs, never candidate config.
export async function captureCandidateInputs({
  candidateRoot,
  approved,
  cliArchive,
  workspaces,
}) {
  assert.ok(workspaces.current, "Missing current Cargo workspace");
  if (approved.lane !== "devnet") {
    const { manifest } = loadBytecodeVerifierManifest(candidateRoot);
    assertPublicVerifierLocks(
      manifest,
      Object.keys(workspaces).map(
        (name) => `maintenance-inputs/cargo/${name}.lock`
      )
    );
  }
  assert.equal(
    await fileDigest(cliArchive),
    approved.cli.sha256,
    "Wrong official CLI archive SHA-256"
  );
  const locks = new Map();
  for (const [name, workspace] of Object.entries(workspaces)) {
    assert.match(name, /^[a-z0-9][a-z0-9.-]*$/);
    const commit = name === "current" ? approved.sui.commit : workspace.commit;
    assert.match(commit, /^[0-9a-f]{40}$/);
    const state = JSON.parse(
      await fs.readFile(path.join(workspace.root, "patch-state.json"), "utf8")
    );
    assert.equal(state.sui.commit, commit, `Wrong prepared pin for ${name}`);
    assert.equal(
      state.sui.resolvedCommit,
      commit,
      `Wrong resolved commit for ${name}`
    );
    locks.set(
      `maintenance-inputs/cargo/${name}.lock`,
      await fs.readFile(path.join(workspace.root, "work/Cargo.lock"))
    );
  }
  const expected = {
    ...approved,
    npmLockSha256: await fileDigest(
      path.join(candidateRoot, "package-lock.json")
    ),
    cargoLocks: Object.fromEntries(
      [...locks]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([file, bytes]) => [file, digest(bytes)])
    ),
  };
  assertReviewedInputs(expected);
  await fs.mkdir(path.join(candidateRoot, "maintenance-inputs/cargo"), {
    recursive: true,
  });
  for (const [file, bytes] of locks) {
    await fs.writeFile(path.join(candidateRoot, file), bytes, { flag: "wx" });
  }
  await fs.writeFile(
    path.join(candidateRoot, candidateManifestPath),
    `${JSON.stringify(expected, null, 2)}\n`,
    { flag: "wx" }
  );
  return expected;
}
