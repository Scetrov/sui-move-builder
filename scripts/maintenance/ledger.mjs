import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const maxLedgerBytes = 8 * 1024 * 1024;

export function newLedger() {
  return { schemaVersion: 1, observedTags: {}, lanes: {} };
}

function parseLedger(text) {
  assert.ok(
    Buffer.byteLength(text) <= maxLedgerBytes,
    "Canary ledger is too large"
  );
  const value = JSON.parse(text);
  assert.equal(value.schemaVersion, 1, "Unsupported canary ledger schema");
  for (const field of ["observedTags", "lanes"]) {
    assert.ok(
      value[field] &&
        typeof value[field] === "object" &&
        !Array.isArray(value[field]),
      `Invalid ledger ${field}`
    );
  }
  assert.ok(
    value.withdrawnTags === undefined ||
      (value.withdrawnTags &&
        typeof value.withdrawnTags === "object" &&
        !Array.isArray(value.withdrawnTags)),
    "Invalid ledger withdrawnTags"
  );
  return value;
}

export async function loadLedger(directory) {
  const file = path.join(directory, "ledger.json");
  try {
    const stat = await fs.stat(file);
    assert.ok(
      stat.isFile() && stat.size <= maxLedgerBytes,
      "Invalid canary ledger file"
    );
    return parseLedger(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    try {
      await fs.access(path.join(directory, "ledger.backup.json"));
    } catch (backupError) {
      if (backupError.code === "ENOENT") return newLedger();
      throw backupError;
    }
    throw new Error(
      "Canary ledger is missing; restore the backup before running again"
    );
  }
}

async function atomicWrite(directory, name, text) {
  const temp = path.join(directory, `.${name}.${randomUUID()}`);
  try {
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, path.join(directory, name));
    const parent = await fs.open(directory, "r");
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  } finally {
    await fs.rm(temp, { force: true });
  }
}

// The supervisor holds one flock on the state directory while writing.
export async function persistLedger(directory, ledger) {
  const text = `${JSON.stringify(ledger, null, 2)}\n`;
  parseLedger(text);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  let previous;
  try {
    previous = await fs.readFile(path.join(directory, "ledger.json"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (previous !== undefined) {
    parseLedger(previous); // Never replace a healthy backup with corrupt data.
    await atomicWrite(directory, "ledger.backup.json", previous);
  }
  await atomicWrite(directory, "ledger.json", text);
}
