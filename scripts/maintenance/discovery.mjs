import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { inventorySuiTags } from "../verification/inventory-sui-tags.mjs";
import { listRegularArchiveMembers } from "./archive-listing.mjs";

export const lanes = ["mainnet", "testnet", "devnet"];
const apiUrl = "https://api.github.com/repos/MystenLabs/sui/releases";
const downloadBase = "https://github.com/MystenLabs/sui/releases/download/";
const exactTag =
  /^(mainnet|testnet|devnet)-v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const fullCommit = /^[0-9a-f]{40}$/;
const maxCliBytes = 3 * 1024 * 1024 * 1024;

function classify(tag) {
  if (typeof tag !== "string" || tag.length > 120) return null;
  const match = exactTag.exec(tag);
  if (!match) return null;
  const [, lane, version, suffix] = match;
  const prereleaseIds = suffix?.split(".") ?? [];
  if (prereleaseIds.some((id) => /^0\d+$/.test(id))) return null;
  return { lane, version, prereleaseIds };
}

// Map only an already verified upstream release. Registry coordinates never
// stand in for the upstream Git ref, CLI checksum, or frozen recipe identity.
export function releaseCoordinates({ tag, commit, releaseId, prerelease }) {
  const source = classify(tag);
  if (
    !source ||
    typeof commit !== "string" ||
    !fullCommit.test(commit) ||
    !Number.isSafeInteger(releaseId) ||
    releaseId <= 0 ||
    typeof prerelease !== "boolean" ||
    (!prerelease && source.prereleaseIds.length > 0)
  ) {
    throw new Error("Cannot map an unverified upstream release identity");
  }
  const { lane, version, prereleaseIds } = source;
  // Disjoint prefixes keep an upstream suffix such as gh.123 from claiming
  // the coordinate generated for a GitHub prerelease whose tag has no suffix.
  const suffix = prereleaseIds.length
    ? `-upstream.${prereleaseIds.join(".")}`
    : prerelease
      ? `-gh.${releaseId}`
      : "";
  return {
    lane,
    branch: lane,
    releaseTag: `${lane}-v${version}${suffix}`,
    packageName: `@scetrov/sui-wasm-builder-${lane}`,
    packageVersion: `${version}${suffix}`,
    distTag: prerelease ? "preview" : "latest",
  };
}

function compareNumber(a, b) {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

function compareRelease(a, b) {
  const right = b.version.split(".");
  for (const [i, value] of a.version.split(".").entries()) {
    const cmp = compareNumber(value, right[i]);
    if (cmp) return cmp;
  }
  const leftIds = a.prereleaseIds,
    rightIds = b.prereleaseIds;
  if (!leftIds.length || !rightIds.length)
    return rightIds.length - leftIds.length;
  for (let i = 0; i < Math.min(leftIds.length, rightIds.length); i++) {
    const left = leftIds[i],
      right = rightIds[i];
    if (left === right) continue;
    const lNum = /^\d+$/.test(left),
      rNum = /^\d+$/.test(right);
    if (lNum && rNum) return compareNumber(left, right);
    if (lNum !== rNum) return lNum ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return leftIds.length - rightIds.length;
}

function cliAsset(tag, release) {
  const name = `sui-${tag}-ubuntu-x86_64.tgz`;
  const url = `${downloadBase}${tag}/${name}`;
  const matches = (release.assets ?? []).filter((asset) => asset.name === name);
  if (matches.length !== 1)
    throw new Error(`Missing or ambiguous official CLI asset for ${tag}`);
  const [asset] = matches;
  if (
    asset.browser_download_url !== url ||
    asset.state !== "uploaded" ||
    !/^sha256:[0-9a-f]{64}$/.test(asset.digest ?? "") ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > maxCliBytes
  ) {
    throw new Error(`Unverifiable official CLI asset for ${tag}`);
  }
  return { url, sha256: asset.digest.slice(7), size: asset.size };
}

function officialIdentity(release, identity, selected) {
  const { tag_name: tag } = release;
  if (
    release.draft !== false ||
    !Number.isSafeInteger(release.id) ||
    release.id <= 0 ||
    typeof release.prerelease !== "boolean" ||
    typeof release.published_at !== "string" ||
    !Number.isFinite(Date.parse(release.published_at))
  ) {
    throw new Error(`Cannot verify publication metadata for ${tag}`);
  }
  if (
    !identity ||
    !fullCommit.test(identity.commit) ||
    (identity.annotatedTagObject !== undefined &&
      !fullCommit.test(identity.annotatedTagObject))
  ) {
    throw new Error(`No verified Git ref for ${tag}`);
  }
  const { prereleaseIds, ...core } = selected;
  return {
    tag,
    commit: identity.commit,
    releaseId: release.id,
    ...(identity.annotatedTagObject
      ? { tagObject: identity.annotatedTagObject }
      : {}),
    ...core,
    prerelease: release.prerelease || prereleaseIds.length > 0,
  };
}

function assertWithdrawalApproval(approval) {
  if (
    !classify(approval?.tag) ||
    typeof approval.commit !== "string" ||
    !fullCommit.test(approval.commit) ||
    (approval.tagObject !== undefined &&
      !fullCommit.test(approval.tagObject)) ||
    (approval.releaseId !== undefined &&
      (!Number.isSafeInteger(approval.releaseId) || approval.releaseId <= 0)) ||
    typeof approval.reason !== "string" ||
    !approval.reason.trim() ||
    approval.reason.length > 300 ||
    Object.keys(approval).some(
      (key) =>
        ![
          "tag",
          "commit",
          "tagObject",
          "releaseId",
          "reason",
          "recordedAt",
        ].includes(key)
    )
  ) {
    throw new Error("Invalid reviewed withdrawal identity or reason");
  }
}

export async function loadWithdrawalApprovals(file) {
  if (file === undefined) return [];
  if (!path.isAbsolute(file))
    throw new Error("Use an absolute reviewed withdrawal policy path");
  const handle = await fs.open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  let policy;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 16_384 || (stat.mode & 0o022) !== 0)
      throw new Error("Invalid reviewed withdrawal policy file");
    policy = JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
  if (
    policy.schemaVersion !== 1 ||
    !Array.isArray(policy.withdrawals) ||
    policy.withdrawals.length > 12
  )
    throw new Error("Invalid reviewed withdrawal policy");
  const tags = new Set();
  for (const approval of policy.withdrawals) {
    assertWithdrawalApproval(approval);
    if (tags.has(approval.tag))
      throw new Error("Duplicate reviewed withdrawal tag");
    tags.add(approval.tag);
  }
  return policy.withdrawals;
}

// `previousTags` contains only persisted official observations for this run's lanes.
// A bad input blocks its own lane without clearing another lane's evidence.
export function selectOfficialReleases(
  tags,
  releases,
  previousTags = {},
  withdrawalChecks = new Map()
) {
  const tagByName = new Map(tags.map((tag) => [tag.tag, tag]));
  return Object.fromEntries(
    lanes.map((lane) => {
      const withdrawals = [];
      try {
        const candidates = new Map();
        for (const release of releases) {
          const selected = classify(release.tag_name);
          if (selected?.lane !== lane || release.draft === true) continue;
          const tag = release.tag_name;
          if (candidates.has(tag))
            throw new Error(`Conflicting release records for ${tag}`);
          candidates.set(tag, {
            ...officialIdentity(release, tagByName.get(tag), selected),
            prereleaseIds: selected.prereleaseIds,
            release,
          });
        }
        for (const [tag, previous] of Object.entries(previousTags)) {
          if (classify(tag)?.lane !== lane) continue;
          const current = candidates.get(tag);
          const withdrawal = withdrawalChecks.get(tag);
          if (withdrawal) {
            if (withdrawal.error) throw new Error(withdrawal.error);
            if (current || releases.some((entry) => entry.tag_name === tag))
              throw new Error(
                `Withdrawn release reappeared in upstream metadata: ${tag}`
              );
            const ref = tagByName.get(tag);
            if (
              ref &&
              (ref.commit !== previous.commit ||
                ref.annotatedTagObject !== previous.tagObject)
            )
              throw new Error(`Withdrawn release Git ref changed: ${tag}`);
            withdrawals.push(withdrawal.approval);
            continue;
          }
          if (
            !current ||
            current.commit !== previous.commit ||
            current.tagObject !== previous.tagObject ||
            (previous.releaseId !== undefined &&
              current.releaseId !== previous.releaseId) ||
            (previous.prerelease !== undefined &&
              current.prerelease !== previous.prerelease)
          ) {
            throw new Error(
              `Observed release tag moved or disappeared: ${tag}`
            );
          }
        }
        const ordered = [...candidates.values()].sort((a, b) =>
          compareRelease(b, a)
        );
        const [head] = ordered;
        if (!head) throw new Error(`No published ${lane} release found`);
        const stable =
          lane === "devnet" ? null : ordered.find((entry) => !entry.prerelease);
        if (lane !== "devnet" && !stable)
          throw new Error(`No stable ${lane} release found`);
        function identity({
          release: _release,
          prereleaseIds: _ids,
          ...entry
        }) {
          return entry;
        }
        function buildInput(entry) {
          return {
            ...identity(entry),
            cli: cliAsset(entry.tag, entry.release),
          };
        }
        const validation = [stable, head]
          .filter(
            (entry, i, entries) => entry && (i === 0 || entry !== entries[0])
          )
          .map(buildInput);
        return [
          lane,
          {
            status: "ok",
            head: identity(head),
            stable: stable ? identity(stable) : null,
            releases: ordered.map(identity),
            validation,
            ...(withdrawals.length ? { withdrawals } : {}),
          },
        ];
      } catch (error) {
        return [
          lane,
          {
            status: "blocked",
            error: error.message,
            ...(withdrawals.length ? { withdrawals } : {}),
          },
        ];
      }
    })
  );
}

function fetchReleaseResponse(url, fetchImpl, token) {
  return fetchImpl(url, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(20_000),
  });
}

async function fetchReleaseJson(url, fetchImpl, token) {
  const response = await fetchReleaseResponse(url, fetchImpl, token);
  if (!response.ok)
    throw new Error(
      `Official release discovery returned HTTP ${response.status}`
    );
  return response.json();
}

export async function listOfficialReleases(
  fetchImpl = fetch,
  token = process.env.SUI_MAINTENANCE_RELEASE_READ_TOKEN
) {
  const records = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await fetchReleaseJson(
      `${apiUrl}?per_page=100&page=${page}`,
      fetchImpl,
      token
    );
    if (
      !Array.isArray(batch) ||
      batch.length > 100 ||
      batch.some((release) => typeof release?.tag_name !== "string")
    ) {
      throw new Error("Invalid official release discovery response");
    }
    records.push(...batch);
    if (batch.length < 100) return records;
  }
  throw new Error("Official release discovery exceeded its pagination budget");
}

export async function discoverOfficialReleases(
  previousTags = {},
  {
    approvals = [],
    confirmed = {},
    fetchImpl = fetch,
    getTags = inventorySuiTags,
    token = process.env.SUI_MAINTENANCE_RELEASE_READ_TOKEN,
  } = {}
) {
  const releases = await listOfficialReleases(fetchImpl, token);
  const refs = getTags();
  const approvalsByTag = new Map(approvals.map((entry) => [entry.tag, entry]));
  for (const [tag, approval] of Object.entries(confirmed)) {
    assertWithdrawalApproval(approval);
    if (approval.tag !== tag || !Object.hasOwn(previousTags, tag))
      throw new Error(
        "Withdrawal ledger entry has no corresponding observation"
      );
    approvalsByTag.set(tag, approval);
  }
  const checks = new Map();
  await Promise.all(
    [...approvalsByTag].map(async ([tag, approval]) => {
      assertWithdrawalApproval(approval);
      if (!Object.hasOwn(previousTags, tag)) return;
      const previous = previousTags[tag];
      const putError = (reason) =>
        checks.set(tag, { error: `${reason}: ${tag}` });
      if (
        previous.commit !== approval.commit ||
        previous.tagObject !== approval.tagObject ||
        previous.releaseId !== approval.releaseId
      ) {
        putError("Reviewed withdrawal does not match the observed release");
        return;
      }
      if (!Object.hasOwn(confirmed, tag)) {
        try {
          const result = await fetchReleaseResponse(
            `${apiUrl}/tags/${encodeURIComponent(tag)}`,
            fetchImpl,
            token
          );
          if (result.status !== 404) {
            putError(
              `Official release API did not confirm withdrawal (HTTP ${result.status})`
            );
            return;
          }
        } catch {
          putError("Official release API could not confirm withdrawal");
          return;
        }
      }
      checks.set(tag, { approval });
    })
  );
  return selectOfficialReleases(refs, releases, previousTags, checks);
}

export async function resolveOfficialRelease(
  tag,
  commit,
  {
    fetchImpl = fetch,
    getTags = inventorySuiTags,
    token = process.env.SUI_MAINTENANCE_RELEASE_READ_TOKEN,
  } = {}
) {
  const selected = classify(tag);
  if (!selected || !fullCommit.test(commit))
    throw new Error("Invalid official release identity");
  const record = await fetchReleaseJson(
    `${apiUrl}/tags/${encodeURIComponent(tag)}`,
    fetchImpl,
    token
  );
  if (record?.tag_name !== tag)
    throw new Error(`Official release response does not match ${tag}`);
  const ref = getTags().find((entry) => entry.tag === tag);
  const release = officialIdentity(record, ref, selected);
  if (release.commit !== commit)
    throw new Error(`Release identity no longer matches ${tag}`);
  return { ...release, cli: cliAsset(tag, record) };
}

export function assertOfficialCliIdentity(stdout, release) {
  const match = /^sui ([0-9.]+)-([0-9a-f]{12,40})$/.exec(stdout.trim());
  if (
    !match ||
    match[1] !== release.version ||
    !release.commit.startsWith(match[2])
  ) {
    throw new Error(`CLI version or commit does not match ${release.tag}`);
  }
}

// Extract only the named binary from a verified official archive, into a new
// private directory. Keep archive downloads out of the repository's tracked state.
export async function acquireOfficialCli(
  release,
  directory,
  fetchImpl = fetch
) {
  const selected = classify(release.tag);
  const asset = release.cli;
  if (
    !selected ||
    selected.lane !== release.lane ||
    selected.version !== release.version ||
    !fullCommit.test(release.commit) ||
    asset?.url !==
      `${downloadBase}${release.tag}/sui-${release.tag}-ubuntu-x86_64.tgz` ||
    !/^[0-9a-f]{64}$/.test(asset.sha256) ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > maxCliBytes
  ) {
    throw new Error("CLI acquisition requires a pinned official release");
  }
  const scratch = await fs.mkdtemp(path.join(directory, "sui-cli-"));
  try {
    const response = await fetchImpl(asset.url, {
      signal: globalThis.AbortSignal.timeout(300_000),
    });
    if (!response.ok || !response.body)
      throw new Error(`CLI download returned HTTP ${response.status}`);
    const archive = path.join(scratch, "sui.tgz");
    const hash = createHash("sha256");
    let size = 0;
    await pipeline(
      Readable.fromWeb(response.body),
      new Transform({
        transform(chunk, _encoding, callback) {
          size += chunk.length;
          if (size > asset.size)
            return callback(
              new Error("Official CLI archive exceeded its expected size")
            );
          hash.update(chunk);
          callback(null, chunk);
        },
      }),
      createWriteStream(archive, { flags: "wx", mode: 0o600 })
    );
    if (size !== asset.size || hash.digest("hex") !== asset.sha256) {
      throw new Error(
        "Official CLI archive size or SHA-256 does not match metadata"
      );
    }

    const members = listRegularArchiveMembers(archive).filter((entry) =>
      /^(?:\.\/)?sui$/.test(entry ?? "")
    );
    if (members.length !== 1)
      throw new Error(
        "Expected one regular root sui entry in the official archive"
      );
    const cli = path.join(scratch, "sui");
    const output = await fs.open(cli, "wx", 0o700);
    try {
      const unpack = spawnSync(
        "tar",
        ["--force-local", "-xOzf", archive, "--", members[0]],
        {
          stdio: ["ignore", output.fd, "pipe"],
          timeout: 60_000,
          maxBuffer: 8192,
        }
      );
      if (unpack.error || unpack.status !== 0)
        throw new Error("Cannot extract the official Sui CLI entry");
    } finally {
      await output.close();
    }
    const version = spawnSync(cli, ["--version"], {
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 4096,
    });
    if (version.error || version.status !== 0)
      throw new Error(`Cannot identify official CLI for ${release.tag}`);
    assertOfficialCliIdentity(version.stdout, release);
    return { cli, archive, directory: scratch, version: version.stdout.trim() };
  } catch (error) {
    await fs.rm(scratch, { recursive: true, force: true });
    throw error;
  }
}
