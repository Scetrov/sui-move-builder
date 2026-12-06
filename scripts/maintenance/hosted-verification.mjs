import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { digest } from "./candidate-policy.mjs";
import { resolveOfficialRelease } from "./discovery.mjs";
import {
  bindHostedBuild,
  requirePublisherEvidence,
} from "./handoff-policy.mjs";
import { inspectPackageArchive } from "./pack-evidence.mjs";
import {
  createReviewedValidator,
  loadReviewedRecipes,
} from "./reviewed-runner.mjs";
import { verifyGitHandoff } from "./verify-git-handoff.mjs";
import {
  bytecodeVersionRouteCandidates,
  loadBytecodeVerifierManifest,
} from "../verification/bytecode-verifier-manifest.mjs";

const [phase, output, ...extra] = process.argv.slice(2);
assert.ok(
  ["rebuild", "check-package"].includes(phase) &&
    path.isAbsolute(output ?? "") &&
    extra.length === 0
);
assert.equal(
  process.env.GITHUB_EVENT_NAME,
  "workflow_run",
  "Use authenticated workflow_run metadata"
);
const repo = process.cwd();
const eventFile = JSON.parse(
  await fs.readFile(process.env.GITHUB_EVENT_PATH, "utf8")
);
const run = eventFile.workflow_run;
const event = {
  repositoryId: eventFile.repository.id,
  headRepositoryId: run.head_repository?.id,
  workflowId: run.workflow_id,
  event: run.event,
  conclusion: run.conclusion,
  headSha: run.head_sha,
};
const approved = JSON.parse(process.env.SUI_MAINTENANCE_APPROVAL || "null");
assert.ok(
  approved?.policy && approved.recipes && approved.publicKey,
  "Protected rebuild approval is not configured"
);
const { policy } = approved;
assert.equal(event.repositoryId, policy.repositoryId);
assert.equal(event.headRepositoryId, policy.repositoryId);
assert.equal(event.workflowId, policy.signalWorkflowId);
assert.equal(event.event, "push");
assert.equal(event.conclusion, "success");
const packedPackage = JSON.parse(
  await fs.readFile(path.join(repo, "package.json"), "utf8")
);
assert.equal(
  policy.packageName,
  packedPackage.name,
  "Protected policy must name this fork package"
);
assert.ok(
  approved.publicKey.length <= 64 * 1024,
  "Verification key is too large"
);

const stateDirectory = await fs.mkdtemp(
  path.join(process.env.RUNNER_TEMP, "sui-hosted-")
);
try {
  const reviewedPath = path.join(stateDirectory, "reviewed-recipes.json");
  await fs.writeFile(
    reviewedPath,
    JSON.stringify({
      schemaVersion: 2,
      baseCommits: policy.reviewedBaseCommits,
      recipes: approved.recipes,
    }),
    { mode: 0o600 }
  );
  const reviewed = await loadReviewedRecipes(stateDirectory);
  const recipes = reviewed.recipes.filter(
    ({ candidate }) => candidate === event.headSha
  );
  assert.equal(
    recipes.length,
    1,
    "Triggering commit must have exactly one reviewed recipe"
  );
  const [{ expected }] = recipes;
  const keyring = path.join(stateDirectory, "public-keyring");
  await fs.mkdir(keyring, { mode: 0o700 });
  execFileSync("gpg", ["--homedir", keyring, "--batch", "--import"], {
    input: approved.publicKey,
    timeout: 30_000,
    maxBuffer: 16 * 1024,
    stdio: ["pipe", "ignore", "pipe"],
  });
  const privateKeys = execFileSync(
    "gpg",
    ["--homedir", keyring, "--batch", "--with-colons", "--list-secret-keys"],
    { encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 }
  );
  assert.doesNotMatch(
    privateKeys,
    /^sec:/m,
    "Only a public verification key is permitted"
  );
  const handoff = verifyGitHandoff({
    repo,
    event,
    policy,
    expected,
    gpg: "/usr/bin/gpg",
    keyring,
  });
  if (phase === "rebuild") {
    const release = await resolveOfficialRelease(
      handoff.claim.upstreamTag,
      handoff.claim.upstreamCommit
    );
    assert.equal(
      release.prerelease,
      false,
      "Prerelease handoffs cannot be authorized"
    );
    if (release.lane === "testnet") {
      execFileSync(
        "bash",
        [
          "scripts/maintenance/fetch-testnet-fixtures.sh",
          path.join(stateDirectory, "fixtures/testnet"),
        ],
        {
          stdio: "inherit",
          timeout: 180_000,
        }
      );
    }
    const build = createReviewedValidator({
      repo,
      stateDirectory,
      // The signed, event-bound commit is the only eligible input here.
      reviewed: { ...reviewed, recipes },
      artifactDirectory: output,
    });
    const outcome = await build(release, {
      inputKey: digest(handoff.tagObject),
    });
    if (outcome.evidence) {
      const log = await fs.open(
        path.join(stateDirectory, outcome.evidence),
        "r"
      );
      try {
        const { size } = await log.stat();
        const tail = Buffer.alloc(Math.min(size, 16_384));
        await log.read(tail, 0, tail.length, size - tail.length);
        console.log(tail.toString("utf8"));
      } finally {
        await log.close();
      }
    }
    assert.equal(
      outcome.status,
      "green",
      `${outcome.stage}: ${outcome.reason || "rebuild failed"}`
    );
  }

  const { manifest } = loadBytecodeVerifierManifest(repo);
  const verifierRoutes = Object.values(manifest.bytecodeVersions)
    .flatMap(bytecodeVersionRouteCandidates)
    .filter(({ verifier }) => manifest.verifiers[verifier].status === "legacy")
    .map(({ distPath }) => distPath);
  const packed = await inspectPackageArchive(
    path.join(output, "candidate.tgz"),
    {
      name: policy.packageName,
      version: expected.packageVersion,
      verifierRoutes,
    }
  );
  const proofPath = path.join(output, "hosted-proof.json");
  if (phase === "rebuild") {
    const evidence = bindHostedBuild(
      handoff,
      packed,
      process.env.GITHUB_RUN_ID
    );
    await fs.writeFile(proofPath, `${JSON.stringify(evidence, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
  } else {
    const evidence = JSON.parse(await fs.readFile(proofPath, "utf8"));
    requirePublisherEvidence(
      handoff,
      packed,
      evidence,
      process.env.GITHUB_RUN_ID
    );
  }
  console.log(
    `Protected ${phase} verified tag ${handoff.tagObject} and commit ${handoff.commit}`
  );
} finally {
  await fs.rm(stateDirectory, { recursive: true, force: true });
}
