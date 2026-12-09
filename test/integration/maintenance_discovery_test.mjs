import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  acquireOfficialCli,
  assertOfficialCliIdentity,
  discoverOfficialReleases,
  listOfficialReleases,
  loadWithdrawalApprovals,
  releaseCoordinates,
  resolveOfficialRelease,
  selectOfficialReleases,
} from "../../scripts/maintenance/discovery.mjs";

const commit = (digit) => digit.repeat(40);
const url = (tag) =>
  `https://github.com/MystenLabs/sui/releases/download/${tag}/sui-${tag}-ubuntu-x86_64.tgz`;
let nextReleaseId = 1;
function release(tag, fields = {}) {
  return {
    id: nextReleaseId++,
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: "2026-01-01T00:00:00Z",
    assets: [
      {
        name: `sui-${tag}-ubuntu-x86_64.tgz`,
        browser_download_url: url(tag),
        state: "uploaded",
        digest: `sha256:${"e".repeat(64)}`,
        size: 123,
      },
    ],
    ...fields,
  };
}
const records = [
  release("mainnet-v1.9.0"),
  release("mainnet-v1.10.0"),
  release("mainnet-v1.11.0", { prerelease: true }),
  release("mainnet-v1.12.0", { draft: true }),
  release("testnet-v1.10.0"),
  release("devnet-v1.10.0"),
  release("experimental-v9.99.0"),
  release("mainnet-v1.010.0"),
];
const tags = records.map(({ tag_name: tag }, i) => ({
  tag,
  commit: commit(String(i)),
}));
const selected = selectOfficialReleases(tags, records);
assert.equal(selected.mainnet.status, "ok");
assert.equal(selected.mainnet.head.tag, "mainnet-v1.11.0");
assert.equal(selected.mainnet.stable.tag, "mainnet-v1.10.0");
assert.deepEqual(
  selected.mainnet.validation.map(({ tag }) => tag),
  ["mainnet-v1.10.0", "mainnet-v1.11.0"]
);
assert.equal(selected.mainnet.releases.length, 3);
assert.equal(selected.testnet.head.version, selected.mainnet.stable.version);
assert.notEqual(selected.testnet.head.commit, selected.mainnet.stable.commit);
assert.equal(selected.devnet.stable, null);
assert.deepEqual(
  selected.devnet.validation.map(({ tag }) => tag),
  ["devnet-v1.10.0"]
);

assert.deepEqual(releaseCoordinates(selected.mainnet.stable), {
  lane: "mainnet",
  branch: "mainnet",
  releaseTag: "mainnet-v1.10.0",
  packageName: "@scetrov/sui-wasm-builder-mainnet",
  packageVersion: "1.10.0",
  distTag: "latest",
});
assert.notEqual(
  releaseCoordinates(selected.mainnet.stable).packageName,
  releaseCoordinates(selected.testnet.stable).packageName
);
const preview = releaseCoordinates(selected.mainnet.head);
assert.equal(preview.releaseTag, "mainnet-v1.11.0-gh.3");
assert.equal(preview.packageVersion, "1.11.0-gh.3");
assert.equal(preview.distTag, "preview");
const explicit = releaseCoordinates({
  ...selected.mainnet.head,
  tag: "mainnet-v1.11.0-gh.3",
});
assert.equal(explicit.packageVersion, "1.11.0-upstream.gh.3");
assert.throws(
  () => releaseCoordinates({ ...selected.mainnet.head, releaseId: 0 }),
  /unverified upstream release identity/
);

for (const observed of [
  { "mainnet-v1.10.0": { commit: commit("b") } },
  { "mainnet-v1.10.0": { commit: commit("1"), releaseId: 20 } },
  { "mainnet-v1.10.0": { commit: commit("1"), prerelease: true } },
  { "mainnet-v1.8.0": { commit: commit("a") } },
  { "mainnet-v1.10.0": { commit: commit("1"), tagObject: commit("a") } },
]) {
  const result = selectOfficialReleases(tags, records, observed);
  assert.match(result.mainnet.error, /moved or disappeared/);
  assert.equal(result.testnet.status, "ok");
}
for (const assets of [
  [],
  [{ ...records[1].assets[0], digest: null }],
  [
    {
      ...records[1].assets[0],
      browser_download_url: "https://example.com/sui.tgz",
    },
  ],
]) {
  const modified = records.map((entry, i) =>
    i === 1 ? { ...entry, assets } : entry
  );
  const result = selectOfficialReleases(tags, modified);
  assert.match(result.mainnet.error, /official CLI asset/);
  assert.equal(result.devnet.status, "ok");
}
assert.match(
  selectOfficialReleases(
    tags.filter((tag) => tag.tag !== "testnet-v1.10.0"),
    records
  ).testnet.error,
  /No verified Git ref/
);
assertOfficialCliIdentity(
  "sui 1.10.0-111111111111\n",
  selected.mainnet.validation[0]
);
assert.throws(
  () =>
    assertOfficialCliIdentity(
      "sui 1.10.0-444444444444",
      selected.mainnet.validation[0]
    ),
  /does not match/
);
assert.throws(
  () =>
    assertOfficialCliIdentity(
      "sui 1.99.0-111111111111",
      selected.mainnet.validation[0]
    ),
  /does not match/
);

const pages = [];
const listed = await listOfficialReleases((request) => {
  pages.push(new URL(request).searchParams.get("page"));
  return Promise.resolve(
    globalThis.Response.json(
      pages.length === 1
        ? Array.from({ length: 100 }, () => records[0])
        : records.slice(1)
    )
  );
});
assert.deepEqual(pages, ["1", "2"]);
assert.equal(listed.length, 107);
await assert.rejects(
  listOfficialReleases(() =>
    Promise.resolve(new globalThis.Response("", { status: 429 }))
  ),
  /HTTP 429/
);

const requests = [];
const exact = {
  fetchImpl: async (request, options) => {
    requests.push({
      request,
      authorization: options.headers.authorization,
      redirect: options.redirect,
    });
    return globalThis.Response.json(records[1]);
  },
  getTags: () => tags,
  token: "synthetic-read-token",
};
assert.deepEqual(
  await resolveOfficialRelease("mainnet-v1.10.0", commit("1"), exact),
  selected.mainnet.validation[0]
);
assert.deepEqual(requests, [
  {
    request:
      "https://api.github.com/repos/MystenLabs/sui/releases/tags/mainnet-v1.10.0",
    authorization: "Bearer synthetic-read-token",
    redirect: "error",
  },
]);
await assert.rejects(
  resolveOfficialRelease("mainnet-v1.10.0", commit("b"), exact),
  /Release identity no longer matches/
);
await assert.rejects(
  resolveOfficialRelease("mainnet-v1.10.0", commit("1"), {
    ...exact,
    fetchImpl: async () => globalThis.Response.json(records[0]),
  }),
  /Official release response does not match/
);

assert.deepEqual(
  await resolveOfficialRelease("mainnet-v1.11.0", commit("2"), {
    ...exact,
    fetchImpl: async () => globalThis.Response.json(records[2]),
  }),
  selected.mainnet.validation[1]
);

const tmp = await fs.mkdtemp(path.join(tmpdir(), "sui-cli-discovery-"));
try {
  const prior = { commit: commit("4"), releaseId: records[4].id };
  const withdrawn = records[4].tag_name;
  const priorTags = { [withdrawn]: prior };
  const available = release("testnet-v1.9.0");
  const releaseList = [
    ...records.filter(({ tag_name }) => tag_name !== withdrawn),
    available,
  ];
  const officialRefs = [
    ...tags.filter(({ tag }) => tag !== withdrawn),
    { tag: available.tag_name, commit: commit("a") },
  ];
  const approval = {
    tag: withdrawn,
    ...prior,
    reason: "Reviewed upstream absence",
  };
  const approvalFile = path.join(tmp, "withdrawals.json");
  await fs.writeFile(
    approvalFile,
    JSON.stringify({ schemaVersion: 1, withdrawals: [approval] }),
    { mode: 0o600 }
  );
  const approvals = await loadWithdrawalApprovals(approvalFile);
  assert.deepEqual(approvals, [approval]);
  await fs.chmod(approvalFile, 0o666);
  await assert.rejects(
    loadWithdrawalApprovals(approvalFile),
    /Invalid reviewed withdrawal policy file/
  );

  const check = ({
    status = 404,
    refs = officialRefs,
    listed = releaseList,
    ...overrides
  } = {}) =>
    discoverOfficialReleases(priorTags, {
      approvals,
      getTags: () => refs,
      fetchImpl: async (endpoint) =>
        endpoint.includes("/tags/")
          ? new globalThis.Response(null, { status })
          : globalThis.Response.json(listed),
      ...overrides,
    });
  const resumed = await check();
  assert.equal(resumed.testnet.status, "ok");
  assert.equal(resumed.testnet.head.tag, available.tag_name);
  assert.deepEqual(resumed.testnet.withdrawals, [approval]);
  assert.deepEqual(
    priorTags,
    { [withdrawn]: prior },
    "Discovery must not erase the observed identity"
  );
  for (const status of [200, 401, 403, 429, 500]) {
    const inconclusive = await check({ status });
    assert.match(inconclusive.testnet.error, /did not confirm withdrawal/);
    assert.equal(inconclusive.mainnet.status, "ok");
  }
  const mismatched = await check({
    approvals: [{ ...approval, releaseId: 900 }],
  });
  assert.match(mismatched.testnet.error, /does not match the observed release/);
  const changed = await check({
    refs: [...officialRefs, { tag: withdrawn, commit: commit("b") }],
  });
  assert.match(changed.testnet.error, /Withdrawn release Git ref changed/);
  const retained = await check({
    approvals: [],
    confirmed: {
      [withdrawn]: { ...approval, recordedAt: "2026-12-08T00:00:00Z" },
    },
    listed: [...releaseList, records[4]],
    refs: [...officialRefs, { tag: withdrawn, commit: prior.commit }],
  });
  assert.match(retained.testnet.error, /Withdrawn release reappeared/);
  assert.equal(retained.mainnet.status, "ok");

  const mockCli = path.join(tmp, "sui");
  const archive = path.join(tmp, "test.tgz");
  await fs.writeFile(
    mockCli,
    "#!/bin/sh\nprintf 'sui 1.10.0-111111111111\\n'\n",
    { mode: 0o700 }
  );
  execFileSync("tar", ["-czf", archive, "-C", tmp, "./sui"]);
  const bytes = await fs.readFile(archive);
  const pinned = {
    ...selected.mainnet.validation[0],
    cli: {
      url: url("mainnet-v1.10.0"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    },
  };
  const fetchArchive = (requested) => {
    assert.equal(requested, pinned.cli.url);
    return Promise.resolve(new globalThis.Response(bytes));
  };
  const verified = await acquireOfficialCli(pinned, tmp, fetchArchive);
  assert.equal(verified.version, "sui 1.10.0-111111111111");
  await assert.rejects(
    acquireOfficialCli(
      { ...pinned, cli: { ...pinned.cli, sha256: "0".repeat(64) } },
      tmp,
      fetchArchive
    ),
    /SHA-256 does not match/
  );
  await assert.rejects(
    acquireOfficialCli({ ...pinned, commit: commit("0") }, tmp, fetchArchive),
    /does not match/
  );
  assert.equal(
    (await fs.readdir(tmp)).filter((name) => name.startsWith("sui-cli-"))
      .length,
    1
  );

  await fs.copyFile(mockCli, path.join(tmp, "prefix sui"));
  for (const member of ["sui", "prefix sui"]) {
    execFileSync("tar", ["-czf", archive, "-C", tmp, member]);
    const contents = await fs.readFile(archive);
    const candidate = {
      ...pinned,
      cli: {
        ...pinned.cli,
        size: contents.length,
        sha256: createHash("sha256").update(contents).digest("hex"),
      },
    };
    const download = () => Promise.resolve(new globalThis.Response(contents));
    if (member === "sui") {
      assert.equal(
        (await acquireOfficialCli(candidate, tmp, download)).version,
        verified.version
      );
    } else {
      await assert.rejects(
        acquireOfficialCli(candidate, tmp, download),
        /one regular root sui entry/
      );
    }
  }
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
console.log(
  "[OK] official lane discovery, immutable tag evidence, and CLI verification"
);
