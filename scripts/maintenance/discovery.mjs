import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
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

// `previousTags` contains only persisted official observations for this run's lanes.
// A bad input blocks its own lane without clearing another lane's evidence.
export function selectOfficialReleases(tags, releases, previousTags = {}) {
  const tagByName = new Map(tags.map((tag) => [tag.tag, tag]));
  return Object.fromEntries(
    lanes.map((lane) => {
      try {
        const candidates = new Map();
        for (const release of releases) {
          const selected = classify(release.tag_name);
          if (selected?.lane !== lane || release.draft === true) continue;
          if (
            release.draft !== false ||
            typeof release.prerelease !== "boolean" ||
            typeof release.published_at !== "string" ||
            !Number.isFinite(Date.parse(release.published_at))
          ) {
            throw new Error(
              `Cannot verify publication metadata for ${release.tag_name}`
            );
          }
          const tag = release.tag_name;
          if (candidates.has(tag))
            throw new Error(`Conflicting release records for ${tag}`);
          const identity = tagByName.get(tag);
          if (
            !identity ||
            !fullCommit.test(identity.commit) ||
            (identity.annotatedTagObject !== undefined &&
              !fullCommit.test(identity.annotatedTagObject))
          ) {
            throw new Error(`No verified Git ref for ${tag}`);
          }
          candidates.set(tag, {
            tag,
            commit: identity.commit,
            ...(identity.annotatedTagObject
              ? { tagObject: identity.annotatedTagObject }
              : {}),
            ...selected,
            prerelease: release.prerelease || selected.prereleaseIds.length > 0,
            release,
          });
        }
        for (const [tag, previous] of Object.entries(previousTags)) {
          if (classify(tag)?.lane !== lane) continue;
          const current = candidates.get(tag);
          if (
            !current ||
            current.commit !== previous.commit ||
            current.tagObject !== previous.tagObject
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
          },
        ];
      } catch (error) {
        return [lane, { status: "blocked", error: error.message }];
      }
    })
  );
}

async function fetchReleaseJson(url, fetchImpl, token) {
  const response = await fetchImpl(url, {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(20_000),
  });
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

export async function discoverOfficialReleases(previousTags) {
  const releases = await listOfficialReleases();
  return selectOfficialReleases(inventorySuiTags(), releases, previousTags);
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
  const tags = getTags().filter((record) => record.tag === tag);
  const lane = selectOfficialReleases(tags, [record])[selected.lane];
  const release = lane.validation?.find(
    (entry) => entry.tag === tag && entry.commit === commit
  );
  if (!release)
    throw new Error(lane.error || `Release identity no longer matches ${tag}`);
  return release;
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
