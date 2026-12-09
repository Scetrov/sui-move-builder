import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCanary } from "./canary.mjs";
import { digest } from "./candidate-policy.mjs";
import {
  discoverOfficialReleases,
  lanes,
  loadWithdrawalApprovals,
} from "./discovery.mjs";
import { writeCanaryMetrics } from "./metrics.mjs";
import {
  createReviewedValidator,
  loadReviewedRecipes,
} from "./reviewed-runner.mjs";
import { readHostedReceipts } from "./hosted-receipts.mjs";
import { reconcilePublication } from "./reconcile-publication.mjs";
import { readRegistryRelease } from "./registry-read.mjs";

// This entrypoint does not sign, push, or publish. A recipe change
// changes the input key so an unchanged upstream head is reconsidered.
const [stateDir, reviewedRecipeId, retryLane, ...extra] = process.argv.slice(2);
if (
  !stateDir ||
  !/^[0-9a-f]{40}$/.test(reviewedRecipeId ?? "") ||
  (retryLane !== undefined && !lanes.includes(retryLane)) ||
  extra.length
) {
  throw new Error(
    "Usage: run-canary.sh STATE_DIR REVIEWED_RECIPE_COMMIT [RETRY_LANE]"
  );
}
const directory = path.resolve(stateDir);
const { bavail, bsize } = await fs.statfs(directory, { bigint: true });
const minFree = 20n * 1024n ** 3n;
if (bavail * bsize < minFree)
  throw new Error("Canary state filesystem needs at least 20 GiB free");
const repo = fileURLToPath(new URL("../..", import.meta.url));
const reviewed = await loadReviewedRecipes(directory);
const approvals = await loadWithdrawalApprovals(
  process.env.SUI_MAINTENANCE_WITHDRAWALS_FILE
);
const ledger = await runCanary({
  stateDir: directory,
  recipeHash: digest(JSON.stringify([reviewedRecipeId, reviewed.text])),
  retryLanes: retryLane ? [retryLane] : [],
  discover: (previous, confirmed) =>
    discoverOfficialReleases(previous, { approvals, confirmed }),
  reconcile: (latest) =>
    reconcilePublication(latest, {
      readHosted: readHostedReceipts(directory),
      readRegistry: readRegistryRelease,
    }),
  afterCheckpoint: (latest) => writeCanaryMetrics(directory, latest),
  validate: createReviewedValidator({
    repo,
    stateDirectory: directory,
    reviewed,
  }),
});
for (const lane of lanes) {
  const state = ledger.lanes[lane];
  console.log(
    JSON.stringify({
      lane,
      discovery: state.discovery,
      head: state.head?.tag,
      ...(ledger.withdrawnTags
        ? {
            withdrawn: Object.keys(ledger.withdrawnTags).filter((tag) =>
              tag.startsWith(`${lane}-`)
            ),
          }
        : {}),
      lastAttempt: state.lastAttempt,
    })
  );
}
