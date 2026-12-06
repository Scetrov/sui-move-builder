import assert from "node:assert/strict";
import path from "node:path";
import { verifyGitCandidate } from "./candidate-policy.mjs";
import { assertVerifiedHandoff, compatibilityTag } from "./handoff-policy.mjs";
import { runTrustedGit } from "./trusted-git.mjs";

const objectId = /^[0-9a-f]{40}$/;

// Use a protected, read-only ref mirror and a public verification keyring.
// Resolve the ref from the authenticated workflow head, never from signal output.
export function verifyGitHandoff({
  repo,
  event,
  policy,
  expected,
  gpg,
  keyring,
}) {
  assert.match(event.headSha, objectId);
  assert.ok(
    path.isAbsolute(gpg) && path.isAbsolute(keyring),
    "Use trusted GPG and keyring paths"
  );
  const git = (args) =>
    runTrustedGit(repo, args, {
      gpg,
      keyring,
      encoding: "utf8",
      maxBuffer: 256 * 1024,
    });
  const matchingRefs = git([
    "for-each-ref",
    `--points-at=${event.headSha}`,
    "--format=%(refname)%09%(objectname)%09%(objecttype)",
    "refs/tags/compat/",
  ]);
  assert.equal(
    matchingRefs.status,
    0,
    "Cannot resolve signed compatibility refs"
  );
  const records = matchingRefs.stdout.trim().split("\n").filter(Boolean);
  assert.equal(
    records.length,
    1,
    "Expected exactly one compatibility tag for triggering commit"
  );
  const [ref, object, kind] = records[0].split("\t");
  assert.equal(kind, "tag", "Compatibility ref must be an annotated tag");
  assert.match(object, objectId);
  const verified = git(["verify-tag", "--raw", object]);
  assert.equal(
    verified.status,
    0,
    "Git could not verify the compatibility tag signature"
  );
  const tagContents = git(["cat-file", "tag", object]);
  assert.equal(tagContents.status, 0, "Cannot read signed tag object");
  const separator = tagContents.stdout.indexOf("\n\n");
  const signature = tagContents.stdout.indexOf(
    "\n-----BEGIN PGP SIGNATURE-----",
    separator
  );
  assert.ok(
    separator > 0 && signature > separator,
    "Malformed signed compatibility tag"
  );
  const headers = tagContents.stdout.slice(0, separator).split("\n");
  const header = (name) =>
    headers.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1);
  const claim = JSON.parse(tagContents.stdout.slice(separator + 2, signature));
  assert.equal(
    ref,
    `refs/tags/${compatibilityTag(claim)}`,
    "Compatibility tag name does not match signed receipt"
  );
  const handoff = assertVerifiedHandoff(
    {
      event,
      tag: {
        name: header("tag"),
        type: header("type"),
        commit: header("object"),
        object,
      },
      status: verified.stderr,
      claim,
    },
    policy
  );
  assert.equal(claim.baseCommit, expected.baseCommit);
  assert.equal(claim.lane, expected.lane);
  assert.equal(claim.upstreamTag, expected.sui.tag);
  assert.equal(claim.upstreamCommit, expected.sui.commit);
  assert.equal(claim.packageVersion, expected.packageVersion);
  verifyGitCandidate(repo, handoff.commit, expected);
  return handoff;
}
