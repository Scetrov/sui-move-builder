# Sui maintenance operation

The canary discovers official releases and can run a reviewed candidate in a credentialless rootless Podman container. Hosted rebuild and same-run archive verification are read-only. Neither workflow has npm write permissions. Do not treat a local green validation or uploaded hosted archive as a published release.

## Run and schedule the canary

Use a dedicated account on the maintenance host with rootless Podman, Git, Node.js, GNU tar, flock and timeout. Use a filesystem with a dedicated quota or volume: the launcher checks 20 GiB of free space at startup, not a per-run disk quota. Keep GitHub App, signing and npm credentials outside the checkout and the candidate container. Install the reviewed builder checkout at `$HOME/.local/share/sui-move-builder` and set `REVIEWED_RECIPE_COMMIT` to its full approved Git SHA in `$HOME/.config/sui-maintenance/recipe.env`.

Copy `scripts/maintenance/systemd/sui-maintenance.service` and `.timer` into `$HOME/.config/systemd/user/`, then run:

```sh
systemctl --user daemon-reload
systemctl --user enable --now sui-maintenance.timer
systemctl --user start sui-maintenance.service
journalctl --user -u sui-maintenance.service
```

`Persistent=true` catches up once on service activation; the canary does not replay every missed hour. A concurrent on-demand run exits without recording a new observation. The same lock covers discovery, serial builds and ledger changes. To pause scheduling use `systemctl --user disable --now sui-maintenance.timer`; allow the active run to finish or explicitly stop `sui-maintenance.service`. A stopped build leaves a running checkpoint that consumes one retry and is never green.

A manual run or explicit retry takes the state path and approved launcher revision. The launcher revision is part of the retry key; candidate bases are approved separately per lane:

```sh
bash scripts/maintenance/run-canary.sh "$HOME/.local/state/sui-maintenance" "$REVIEWED_RECIPE_COMMIT"
bash scripts/maintenance/run-canary.sh "$HOME/.local/state/sui-maintenance" "$REVIEWED_RECIPE_COMMIT" testnet
```

### Reviewed candidates

Without `reviewed-recipes.json` in the state directory the canary only discovers releases and reports no reviewed candidate. The operator-owned file contains `schemaVersion: 2`, a `baseCommits` map from lane to full reviewed SHA, and a `recipes` array of `{ candidate, expected }`. `candidate` is an exact commit in the local Git object store; `expected` is the independently approved build-input manifest, not JSON supplied by the candidate. Its `baseCommit` must match the map entry for its own lane. Use `captureCandidateInputs` from a trusted checkout after running the chosen profiles and affected verifier routes; it verifies the official CLI archive checksum and prepared commit, captures Cargo locks and hashes the npm lock. The candidate must commit these inputs at `maintenance-inputs/`. Public candidates validate the verifier manifest, generated routing configuration, and CLI pipeline documentation pin before installing dependencies or building. Their Cargo lock set must cover exactly the current workspace and the bundled legacy verifier routes, not investigation-only verifier entries. The current verifier's version, tag and commit must match the candidate pin. When a new public head requires verifier changes, compare the upstream serializer, deserializer, compiler and route evidence and review those changes in the base recipe; a mechanical candidate cannot change either verifier file. If a higher release requires a port, review the recipe and fixture changes before allowing the candidate. Direct fixed-lane commands still enforce their original compiler pins. Frozen validation instead supplies the supervisor's manifest to the lane parity gate, which checks the selected prepared pin, CLI identity and approved fixture bytes before accepting results.

Use `captureFixtureHashes` in `scripts/maintenance/fixture-evidence.mjs` to populate the reviewed recipe's `fixtures` array from the actual snapshots. For mainnet, use `basics` for `examples/move/basics` and `move-stdlib` and `sui-framework` for those upstream framework package directories. For devnet use `devnet-probe` for `test/integration/fixtures/maintenance/devnet` and `move-stdlib` for the upstream package directory. For testnet use `world-contracts` for the pinned World `contracts/` directory and `world-framework` for `crates/sui-framework/packages` in the pinned framework checkout. Do not use a changed digest to approve an unreviewed fixture.

Testnet builds read the pinned fixtures from `fixtures/testnet` in the state directory. Use `bash scripts/maintenance/fetch-testnet-fixtures.sh <state>/fixtures/testnet`. The canary mounts only those fixtures, the verified candidate checkout, the approved manifest and the verified CLI; the lockfiles, workspace SHA and public WASM versions are checked in the container.

### Qualify a reviewed recipe without writes

Use a fresh export of the exact approved candidate commit in a credentialless container. Verify the candidate against its approved lane base before exporting it. Use the recipe's digest-pinned image, and confirm the same digest can be pulled by both the maintenance host and the hosted runner. A `localhost` image qualifies only for a local rehearsal. Verify the official CLI archive checksum before extraction, and mount the resulting binary and independently approved manifest read-only. For testnet, also mount the pinned fixture snapshots read-only and set `SUI_MAINTENANCE_FIXTURES_DIR` to that mount.

From the exported candidate root in that container, run the complete validation once:

```sh
node scripts/maintenance/validate-frozen-candidate.mjs \
  /reviewed-manifest.json /reviewed-sui --maintenance-gates
```

Keep publication and signing disabled. For a cold measurement, use an empty build cache and record any caches supplied by the image or runner. Save the exit status, elapsed wall time, peak disk usage, runtime identities from `Frozen build evidence`, and (for a public lane) the archive and canonical shipped-file evidence from `Packed build evidence` before deleting the workspace. Record the matching canary attempt and Grafana evidence for a scheduled run. A resumed set of gates or a fixed older lane check does not qualify the selected release; if a gate fails, review the recipe fix and repeat from a fresh export.

### Inspect and recover

- Ledger and automatic previous checkpoint: `ledger.json` and `ledger.backup.json` in the state directory. For a missing or corrupt ledger, stop timer and service, preserve the current files, verify the backup against available signed refs and registry state, then atomically restore `ledger.backup.json` as `ledger.json`. Do not clear held or unsettled releases by starting from an empty ledger.
- Local attempt evidence: `evidence/` and the service journal. The canary reconciles an operator-imported protected receipt at `hosted-receipts/<tag-object>.json` against the public npm package; no signal workflow output belongs in that directory. Receipt import must confirm the protected workflow run, its terminal status, the exact signed tag and the same-run archive binding. Automated hosted receipt collection is not configured in this checkout.
- Metrics: the canary atomically writes `sui-canary.prom`. Have the authorized textfile collector read only that file. Provision `observability/canary.rules.yml` in the external Prometheus evaluator and `observability/canary.dashboard.json` in the approved Grafana folder. Use the dashboard's Prometheus datasource, follow the upstream release link and use the linked hosted runs or local journal for evidence. Missing metrics or six hours without a discovery update alert independently of the canary; a signed handoff without a terminal result also alerts after six hours.
- Validate the rule expressions offline with `promtool test rules canary.rules-test.yml` from `scripts/maintenance/observability`. The test covers a stale host, missing metrics, a freshly observed unchanged head, a dropped handoff and blocked publication. A dashboard render and datasource routing still need the deployment environment.

## Hosted handoff and publication controls

The `Sui compatibility signal` workflow has no permissions and never provides an artifact selection. `Sui protected rebuild` runs policy from the protected default-branch SHA, resolves the annotated tag independently and verifies it using an approved public key. Its `check-package` job downloads only that run's artifact and rechecks the content and exact tag-object/commit binding without executing it. Re-run all jobs on the protected run for the same tag; never replace an immutable tag to retry.

Before enabling a live publisher, verify fork branch/tag rulesets including creation-only `compat/` tags, exact dedicated signing-key fingerprint, scoped GitHub App installation capabilities and secret isolation. Configure `SUI_MAINTENANCE_APPROVAL` as trusted GitHub repository policy with the fork repository ID, signal workflow ID, `reviewedBaseCommits` map matching the canary's `baseCommits`, fork npm package name, signing fingerprint, public key and the same approved `recipes`. Unconfigured policy blocks the protected rebuild. Do not put a signing key, npm credential or an App key in that variable.

The fork package needs operator-controlled npm bootstrap before OIDC can be configured. The [npm trusted publishing documentation](https://docs.npmjs.com/trusted-publishers/#managing-dist-tags-with-trusted-publishing) requires npm 11.21.0+ (or 12.2.0+ on the 12.x line) and separately granted `npm publish` and `npm dist-tag` actions on a supported hosted runner. Do not fall back to a long-lived token or move `latest`. Validate the protected job and permissions before giving a publisher OIDC authority. Live Apps, repository protections, package bootstrap, consumer acceptance and the Grafana deployment are operator prerequisites; local policy tests do not establish them.

To revoke authorization, pause the timer and disable the protected publishing entrypoint if configured, revoke the App installation's write access and the npm trusted publisher, and remove the retired signing fingerprint from protected policy before accepting a replacement. Preserve old handoff evidence. Rollback policy requires establishing a protected per-lane hold before moving its channel to a retained verified version. Only the operator clears the hold; retry honors it. The other public lane and `latest` are untouched. The registry mutation adapter is not enabled in this checkout.
