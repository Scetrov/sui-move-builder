import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { listRegularArchiveMembers } from "./archive-listing.mjs";
import { digest } from "./candidate-policy.mjs";

const maxArchiveBytes = 128 * 1024 * 1024;
const safeContentPath = /^package\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
const fileNames = ["sui_move_wasm.js", "sui_move_wasm_bg.wasm"];

// Never extract a candidate archive over the trusted checkout. Read each
// regular member by exact name and hash its bytes rather than tar metadata.
export async function inspectPackageArchive(archivePath, expected) {
  const archive = path.resolve(archivePath);
  const stat = await fs.stat(archive);
  assert.ok(
    stat.isFile() && stat.size <= maxArchiveBytes,
    "Invalid npm archive size"
  );
  const members = new Set();
  for (const member of listRegularArchiveMembers(archive)) {
    assert.ok(
      member &&
        safeContentPath.test(member) &&
        !member.split("/").some((part) => part === "." || part === ".."),
      `Invalid packed entry: ${member}`
    );
    assert.ok(!members.has(member), `Duplicate packed entry: ${member}`);
    members.add(member);
  }
  assert.ok(
    members.size > 0 && members.size <= 256,
    "Invalid packed file count"
  );
  const required = (member) =>
    assert.ok(
      members.has(`package/${member}`),
      `Missing packed file: ${member}`
    );
  const memberBytes = (member) =>
    execFileSync("tar", ["--force-local", "-xOzf", archive, "--", member], {
      maxBuffer: maxArchiveBytes,
      timeout: 60_000,
    });
  required("package.json");
  const manifest = JSON.parse(memberBytes("package/package.json"));
  assert.equal(manifest.name, expected.name, "Wrong packed package name");
  assert.equal(
    manifest.version,
    expected.version,
    "Wrong packed package version"
  );
  for (const [entry, profile] of [
    [".", "lite"],
    ["./full", "full"],
    ["./verification", "verification"],
  ]) {
    const dir = `dist/${profile}`;
    for (const [condition, file] of [
      ["types", "index.d.ts"],
      ["import", "index.js"],
      ["require", "index.cjs"],
    ]) {
      assert.equal(
        manifest.exports?.[entry]?.[condition],
        `./${dir}/${file}`,
        `Wrong ${entry} ${condition} export`
      );
      required(`${dir}/${file}`);
    }
    for (const file of fileNames) required(`${dir}/${file}`);
  }
  for (const route of expected.verifierRoutes) {
    assert.match(route, /^dist\/verification\/v\d+\/[a-z0-9-]+$/);
    for (const file of fileNames) required(`${route}/${file}`);
  }
  const files = [...members].sort().map((member) => ({
    path: member.slice(8),
    sha256: digest(memberBytes(member)),
  }));
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  return {
    name: manifest.name,
    version: manifest.version,
    files,
    contentSha256: digest(JSON.stringify(files)),
    integrity: `sha512-${hash.digest("base64")}`,
  };
}

export async function packCandidate({ repo, output, expected }) {
  const dir = path.resolve(output);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const json = execFileSync(
    "npm",
    [
      "pack",
      "--ignore-scripts",
      "--offline",
      "--json",
      "--pack-destination",
      dir,
    ],
    {
      cwd: repo,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 256 * 1024,
    }
  );
  const packs = JSON.parse(json);
  assert.equal(packs.length, 1, "Expected one npm archive");
  const [pack] = packs;
  assert.match(pack.filename, /^[a-zA-Z0-9._-]+\.tgz$/);
  const archive = path.join(dir, pack.filename);
  const evidence = await inspectPackageArchive(archive, expected);
  assert.equal(
    pack.integrity,
    evidence.integrity,
    "Packed archive integrity disagrees with npm"
  );
  return { archive, ...evidence };
}
