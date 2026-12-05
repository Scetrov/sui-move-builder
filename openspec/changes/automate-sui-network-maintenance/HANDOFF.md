# Handoff: automate-sui-network-maintenance

_Updated: 2026-12-05 22:30 UTC · Task progress: 7/15 · State: Testnet reproduces on a standard GitHub runner; protected handoff and Habiki candidate acceptance are open._

## Current position

The signed testnet `v1.85.2` recipe (`f8450c4`) and portable candidate (`b05b7ac`) are ancestors of `origin/ops/sui-26.04-full-replay`. The default builder pin stays `mainnet-v1.71.1`. [Draft PR #1](https://github.com/Scetrov/sui-move-builder/pull/1) proposes replacing the fork's inherited release publisher with the read-only protected workflow. The fork's `main` is still unprotected and has no rulesets. The isolated trial did not use the protected signed-tag path, create a compatibility tag, or acquire npm authority.

Habiki runs the discovery-only NixOS timer from checkpoint `998886e`. On-demand and scheduled discovery refreshed the ledger, backup, and metrics. The [Grafana dashboard](https://metrics.net.scetrov.live/grafana/d/sui-network-maintenance/sui-network-maintenance) rendered all three lanes; Prometheus cleared its startup missing-data alert. External alert delivery, a dropped live hosted trigger, and a scheduled candidate run remain unverified. In `~/source/nixos`, preserve the staged timer, backup/prebuild, monitoring and dashboard changes, and the unrelated unstaged `scripts/cleanup-disk.sh` edits.

## Reproducibility evidence

- The public OCI image is `ghcr.io/scetrov/sui-move-builder-maintenance@sha256:38212217c50e4730e95c27cd36a4bb935ab6d920b46e108066aadc8d4c0386b1` (Debian Trixie, Linux x64, 1.46 GB compressed). The [Ubuntu 26.04 disk probe](https://github.com/Scetrov/sui-move-builder/actions/runs/47574192552) verified an unauthenticated pull and Podman smoke test. The runner reported 79 GiB free after the smoke test; no cleanup or larger runner was used.
- Two fresh local runs of the frozen testnet recipe passed in 16m 44s and 17m 09s and finished at 9.4 GiB each. The [credentialless GitHub replay](https://github.com/Scetrov/sui-move-builder/actions/runs/47574519181) passed in 28 minutes and matched all 41 shipped files, canonical content SHA-256 `03b6eaf2c1b16b3deb4fc5c16c7dcd010640d0e6a88fb54555f307ae15d68132`. It ran the existing frozen runner, not the protected handoff, and did not upload the archive. Disk readings are snapshots, not a peak measurement.
- Local archives, manifests, and logs are in `.sui-build/approved-testnet-replay.CijiVw/`; GitHub probe logs and IDs are in `.sui-build/runner-disk-probe/`. The older draft archive used `/cargo-cache`; the reproducible local and hosted images use `/home/node/.cargo`. Rust embeds Cargo paths in WASM artifacts, so do not reuse the older archive's digests or change container paths between runners.
- All three fixed-lane tests passed against matching official CLIs; the frozen testnet replay used the World fixture digests and checked the dependency-policy rejection, CLI/WASM identities, full root tests, release/audit/browser gates, and both historical proofs. Disposable signed-tag tests passed; they do not prove real GitHub protections or App authentication. Fixed older lane gates do not qualify the observed mainnet and devnet heads.
- Frontier Flow at `a4e75fa` passed its real-WASM fixtures, typecheck and Vite build from a disposable checkout after pinning its trial artifact's digest. Builder Programme at `1c8183d` has no committed integrated offline worker to run. Neither trial certifies an Actions-produced archive.

## Next actions

1. Establish and verify fork default-branch and immutable compatibility tag protections, the scoped GitHub App, and the dedicated signer. Review PR #1 before merging. Configure approved lane inputs and run the protected handoff with npm authority disabled; verify exact signed tag binding, packed-file equality, and missing/mismatched evidence rejection.
2. Back up and verify Habiki's ledger, install the approved lane recipe, and qualify a scheduled no-write build with the NixOS prebuild controls. Record runtime, peak disk, and Grafana evidence, including dropped handoff and alert delivery. Qualify the observed mainnet and devnet heads separately against their exact official CLIs and reviewed bases.
3. Verify npm ownership/bootstrap and trusted-publisher permissions for `npm publish` and `npm dist-tag` before enabling registry writes. Keep rollback and interrupted-promotion checks open until exercised. Verify both consumers with the final hosted archive, including a concrete Builder Programme offline worker revision.

See [builder operations](../../../scripts/maintenance/OPERATIONS.md) and `~/source/nixos/docs/sui-maintenance.md` for deployment and recovery.
