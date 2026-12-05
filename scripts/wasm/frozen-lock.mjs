import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";

const sha256 = /^[0-9a-f]{64}$/;

export function lockDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function readFrozenCargoLock(env = process.env) {
  const file = env.SUI_WASM_FROZEN_LOCK;
  const digest = env.SUI_WASM_FROZEN_LOCK_SHA256;
  if (file === undefined && digest === undefined) return null;
  if (!file || !sha256.test(digest ?? "")) {
    throw new Error("Frozen Cargo lock requires a path and lowercase SHA-256");
  }
  const bytes = await fs.readFile(file);
  if (lockDigest(bytes) !== digest) {
    throw new Error("Frozen Cargo lock does not match its expected SHA-256");
  }
  return { bytes, digest };
}

export async function assertEffectiveCargoLock(file, digest) {
  if (lockDigest(await fs.readFile(file)) !== digest) {
    throw new Error("Prepared Cargo.lock differs from the frozen build input");
  }
}
