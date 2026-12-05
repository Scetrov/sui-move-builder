import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";

// The collector's directory is operator-owned and not mounted in builds.
// Receipts are accepted only for the exact immutable tag object being polled.
export function readHostedReceipts(stateDirectory) {
  return async (handoff) => {
    assert.match(handoff.tagObject, /^[0-9a-f]{40}$/);
    const file = path.join(
      stateDirectory,
      "hosted-receipts",
      `${handoff.tagObject}.json`
    );
    let receipt;
    try {
      const stat = await fs.lstat(file);
      assert.ok(
        stat.isFile() && stat.size <= 16_384,
        "Invalid protected hosted receipt"
      );
      receipt = JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    assert.match(String(receipt.runId), /^[1-9]\d*$/);
    assert.equal(receipt.tagObject, handoff.tagObject);
    return {
      ...receipt,
      evidence: `https://github.com/Scetrov/sui-move-builder/actions/runs/${receipt.runId}`,
    };
  };
}
