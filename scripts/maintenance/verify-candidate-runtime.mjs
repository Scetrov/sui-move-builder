import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertCandidateRuntime,
  assertReviewedInputs,
  currentLock,
} from "./candidate-policy.mjs";
import { assertEffectiveCargoLock } from "../wasm/frozen-lock.mjs";

// Run only after field-level approval, in the credentialless build environment.
// The caller supplies the CLI extracted from the checksum-verified archive.
export async function verifyCandidateRuntime({
  expected,
  workspace,
  dist,
  cli,
}) {
  assertReviewedInputs(expected);
  const patchState = JSON.parse(
    await fs.readFile(path.join(workspace, "patch-state.json"), "utf8")
  );
  const cliVersion = execFileSync(cli, ["--version"], {
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 4096,
  });
  await assertEffectiveCargoLock(
    path.join(workspace, "work/Cargo.lock"),
    expected.cargoLocks[currentLock]
  );
  const versions = {};
  for (const profile of ["lite", "full", "verification"]) {
    const dir = path.resolve(dist, profile);
    const api = await import(pathToFileURL(path.join(dir, "index.js")).href);
    const wasm = await fs.readFile(path.join(dir, "sui_move_wasm_bg.wasm"));
    versions[profile] = await api.getPinnedSuiVersion({ wasm });
  }
  assertCandidateRuntime({ patchState, cliVersion, versions }, expected);
  return { cliVersion: cliVersion.trim(), versions };
}
