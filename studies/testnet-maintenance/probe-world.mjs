// Read-only witness for the study, not a release/parity test. See README.md.
// Run from an isolated npm consumer containing the alias described in the study.
import { createRequire } from "node:module";
import process from "node:process";
import { Buffer } from "node:buffer";
import console from "node:console";
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [contracts, framework] = process.argv
  .slice(2)
  .map((p) => path.resolve(p));
const consumer = createRequire(path.resolve("package.json"));
const pkg = "@scetrov/sui-move-builder";
const frameworkRev = "2a0becb2fcc6989e492981104af67f62f2c9511a";
const frameworkUrl = "https://github.com/MystenLabs/sui.git";
function snapshot(dir) {
  const files = {};
  function visit(rel) {
    for (const item of fs.readdirSync(path.join(dir, rel), {
      withFileTypes: true,
    })) {
      const key = path.join(rel, item.name);
      if (item.isDirectory()) visit(key);
      else if (item.isFile() && /(?:\.move|\.toml|Move\.lock)$/.test(key))
        files[key] = fs.readFileSync(path.join(dir, key), "utf8");
    }
  }
  visit("");
  return files;
}
function subdir(rev, url, sub) {
  if (
    rev !== frameworkRev ||
    url !== frameworkUrl ||
    !/^crates\/sui-framework\/packages\/(move-stdlib|sui-framework)$/.test(sub)
  )
    throw new Error(`Not a pinned framework package: ${url}@${rev}:${sub}`);
  return path.join(framework, path.basename(sub));
}
const fetcher = {
  fetch(url, rev, sub) {
    return snapshot(subdir(rev, url, sub));
  },
  fetchFile(url, rev, key) {
    const dir = subdir(rev, url, path.posix.dirname(key));
    const name = path.basename(key);
    return snapshot(dir)[name] ?? null;
  },
  getResolvedSha(url, rev) {
    return url === frameworkUrl && rev === frameworkRev ? rev : undefined;
  },
  fetchLocal(rel) {
    if (!/^\.\.\/(core|creation|variant|power)$/.test(rel))
      throw new Error(`Unexpected sibling: ${rel}`);
    return snapshot(path.join(contracts, path.basename(rel)));
  },
};
const flags = { network: "testnet", fetcher };
for (const [entry, profile] of [
  [pkg, "lite"],
  [`${pkg}/full`, "full"],
  [`${pkg}/verification`, "verification"],
]) {
  const cjs = consumer.resolve(entry);
  const api = await import(
    pathToFileURL(path.join(path.dirname(cjs), "index.js"))
  );
  const wasm = fs.readFileSync(
    path.join(path.dirname(cjs), "sui_move_wasm_bg.wasm")
  );
  console.log(
    JSON.stringify({
      profile,
      sui: await api.getPinnedSuiVersion({ wasm }),
      cjsVersionApi: typeof consumer(entry).getPinnedSuiVersion,
    })
  );
  if (profile !== "lite") continue;
  for (const [name, withUnpublishedDependencies] of [
    ["currency", false],
    ["core", false],
    ["character", false],
    ["inventory", false],
    ["character", true],
    ["inventory", true],
  ]) {
    const result = await api.dumpMovePackage({
      ...flags,
      wasm,
      withUnpublishedDependencies,
      files: snapshot(path.join(contracts, name)),
    });
    console.log(
      JSON.stringify(
        result.error
          ? {
              name,
              withUnpublishedDependencies,
              category: result.category,
              error: result.error.slice(0, 800),
            }
          : {
              name,
              withUnpublishedDependencies,
              modules: result.modules.length,
              dependencies: result.dependencies,
              digest: Buffer.from(result.digest).toString("hex"),
              lockSha256: createHash("sha256")
                .update(result.moveLock)
                .digest("hex"),
            }
      )
    );
  }
}
