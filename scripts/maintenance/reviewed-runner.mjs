import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import {
  assertReviewedBase,
  assertReviewedInputs,
  comparePackageVersions,
  verifyGitCandidate,
} from "./candidate-policy.mjs";
import { acquireOfficialCli } from "./discovery.mjs";
import { runTrustedGit } from "./trusted-git.mjs";

const fullCommit = /^[0-9a-f]{40}$/;
export async function loadReviewedRecipes(stateDirectory) {
  const recipePath = path.join(stateDirectory, "reviewed-recipes.json");
  let text;
  try {
    text = await fs.readFile(recipePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { recipes: [], text: "" };
    throw error;
  }
  assert.ok(
    Buffer.byteLength(text) <= 512 * 1024,
    "Reviewed recipe file is too large"
  );
  const config = JSON.parse(text);
  assert.equal(config.schemaVersion, 2);
  assert.ok(Array.isArray(config.recipes) && config.recipes.length <= 24);
  for (const recipe of config.recipes) {
    assert.match(recipe.candidate, fullCommit);
    assertReviewedInputs(recipe.expected);
    assertReviewedBase(
      recipe.expected.baseCommit,
      recipe.expected.lane,
      config.baseCommits
    );
  }
  return { recipes: config.recipes, text };
}

function execute(command, args, options) {
  const result = spawnSync(command, args, options);
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${command} returned exit ${result.status ?? result.signal}`
    );
  return result.stdout;
}

export function selectReviewedRecipe(recipes, release) {
  const [newest, next] = recipes
    .filter(
      ({ expected }) =>
        expected.lane === release.lane &&
        expected.sui.tag === release.tag &&
        expected.sui.commit === release.commit &&
        expected.cli.sha256 === release.cli.sha256
    )
    .sort((a, b) =>
      comparePackageVersions(
        b.expected.packageVersion,
        a.expected.packageVersion
      )
    );
  if (
    !newest ||
    newest.expected.packageVersion === next?.expected.packageVersion
  )
    return undefined;
  return newest;
}

// The timer may run in shadow mode without any approved candidate. Deployment
// authorizes recipes explicitly; this process never signs or publishes a build.
export function createReviewedValidator({
  repo,
  stateDirectory,
  reviewed,
  artifactDirectory,
}) {
  return async (release, { inputKey }) => {
    assert.match(inputKey, /^[0-9a-f]{64}$/);
    const recipe = selectReviewedRecipe(reviewed.recipes, release);
    if (!recipe) {
      return {
        status: "blocked",
        stage: "reviewed-recipe",
        reason: "No unique reviewed candidate for this release identity",
      };
    }
    const { expected, candidate } = recipe;
    try {
      verifyGitCandidate(repo, candidate, expected);
    } catch (error) {
      return {
        status: "blocked",
        stage: "candidate-policy",
        reason: error.message,
      };
    }

    const scratch = await fs.mkdtemp(path.join(stateDirectory, "candidate-"));
    const output = path.join(stateDirectory, "evidence");
    await fs.mkdir(output, { recursive: true, mode: 0o700 });
    const evidence = `evidence/${inputKey}-${randomUUID()}.log`;
    const log = await fs.open(path.join(stateDirectory, evidence), "wx", 0o600);
    let stage = "cli-identity";
    try {
      const { cli } = await acquireOfficialCli(release, scratch);
      stage = "checkout";
      const checkout = path.join(scratch, "checkout");
      await fs.mkdir(checkout, { mode: 0o700 });
      const archive = runTrustedGit(
        repo,
        ["archive", "--format=tar", candidate],
        { maxBuffer: 64 * 1024 * 1024 }
      );
      assert.equal(archive.status, 0, "Unable to export verified candidate");
      execute(
        "tar",
        ["-x", "--no-same-owner", "--no-same-permissions", "-C", checkout],
        { input: archive.stdout, timeout: 30_000 }
      );
      const trusted = path.join(scratch, "expected.json");
      await fs.writeFile(trusted, JSON.stringify(expected), {
        flag: "wx",
        mode: 0o400,
      });
      stage = "frozen-build";
      const mounts = [
        "-v",
        `${checkout}:/workspace:rw`,
        "-v",
        `${trusted}:/reviewed-manifest.json:ro`,
        "-v",
        `${cli}:/reviewed-sui:ro`,
      ];
      if (release.lane === "testnet") {
        const fixtures = path.join(stateDirectory, "fixtures/testnet");
        await fs.access(fixtures);
        mounts.push(
          "-v",
          `${fixtures}:/reviewed-fixtures:ro`,
          "-e",
          "SUI_MAINTENANCE_FIXTURES_DIR=/reviewed-fixtures"
        );
      }
      execute(
        "podman",
        [
          "run",
          "--rm",
          "--platform=linux/amd64",
          "--userns=keep-id:uid=1000,gid=1000",
          "--memory=12g",
          "--cpus=4",
          "--pids-limit=256",
          "--timeout=3000",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "--workdir=/workspace",
          ...mounts,
          expected.image,
          "node",
          "scripts/maintenance/validate-frozen-candidate.mjs",
          "/reviewed-manifest.json",
          "/reviewed-sui",
          "--maintenance-gates",
        ],
        { stdio: ["ignore", log.fd, log.fd], timeout: 3050_000 }
      );
      if (artifactDirectory && release.lane !== "devnet") {
        stage = "pack";
        const packDir = path.join(checkout, ".sui-build/candidate-pack");
        const archives = (
          await fs.readdir(packDir, { withFileTypes: true })
        ).filter(
          (entry) => entry.isFile() && /^[a-zA-Z0-9._-]+\.tgz$/.test(entry.name)
        );
        assert.equal(
          archives.length,
          1,
          "Expected exactly one validated candidate archive"
        );
        await fs.mkdir(artifactDirectory, { mode: 0o700 });
        const archive = path.join(artifactDirectory, "candidate.tgz");
        await fs.copyFile(
          path.join(packDir, archives[0].name),
          archive,
          constants.COPYFILE_EXCL
        );
        return { status: "green", stage: "parity", evidence, archive };
      }
      return { status: "green", stage: "parity", evidence };
    } catch (error) {
      const cause = error.cause?.code ?? error.code;
      const transient =
        stage === "cli-identity" &&
        (["ETIMEDOUT", "ECONNRESET", "EAI_AGAIN"].includes(cause) ||
          /HTTP (429|5\d\d)\b/.test(error.message) ||
          error.name === "TimeoutError");
      return {
        status: transient ? "transient" : "blocked",
        stage,
        reason: error.message,
        evidence,
      };
    } finally {
      await log.close();
      await fs.rm(scratch, { recursive: true, force: true });
    }
  };
}
