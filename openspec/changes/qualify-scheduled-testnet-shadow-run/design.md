## Context

The frozen testnet World qualification took 17m 17s locally and finished with a 9.39 GiB checkout; neither figure measures peak resource demand. The archived handoff records discovery-only operation on Habiki, not a scheduled build or delivered notification. The service permits 12 GiB of memory and the launcher checks for 20 GiB of free disk; neither is proof of spare capacity.

## Goals / Non-Goals

Prove one real scheduled build, one unchanged tick, and operator-visible failure and recovery. Keep the existing on-demand path intact. Do not add an orchestrator, new dashboard, signing service, publisher, or production rollback adapter. Live signed-tag handoff is a later, independent no-publish trial; npm promotion and rollback come after that.

## Decisions

1. **Choose the host from evidence.** Check current memory and disk headroom, co-tenants, rootless Podman limits, and space for build spikes with the host owner. Use Habiki only if safe; otherwise use an already available approved host with the same timer and container, or leave the trial blocked. Do not move the workload onto a busy host just because discovery fits there.
2. **Approve one recipe, not a lane wildcard.** Use the existing timer, overlap lock, serial validator, and operator-owned recipe manifest. Supply only an eligible, independently reviewed testnet commit with its matching official CLI checksum, pinned fixtures, effective locks, and digest-pinned image available on that host. Keep signing keys, App write credentials, and npm credentials out of the host job. If the head changes, stop for recipe review rather than substituting the latest release or forcing a green result.
3. **Keep the proof small.** Record the candidate and upstream identities, the matching runtime and CLI versions, gate results, canonical packed-file digest, resource observations and log reference from the timer-triggered attempt. The digest in the frozen build log is sufficient; no artifact service is needed. On the next unchanged tick check that discovery advanced and the attempt identity and build count did not.
4. **Test what the operator sees.** Reuse the textfile metrics, external Prometheus rules and Grafana dashboard. Exercise fresh discovery with a failed candidate using isolated trial state; keep last green visible. Run a notification drill with missing or six-hour-stale discovery through the real evaluator and approved receiver, then restore healthy input and verify resolution. A dashboard screenshot or rule unit test alone cannot prove delivery. Do not interrupt unrelated monitoring or falsify live timestamps.

## Risks / Trade-offs

- **Discovery window exhausted or a tag changes identity:** retain fail-closed behavior and ledger history. The 20-page limit is an unattended-operation constraint, not a reason to build a release index for this trial.
- **Resource contention or missed ticks:** stop the trial if the agreed headroom is lost. A skipped or timed-out run is not success. Record whether disk and memory figures are peaks or snapshots.
- **Alerts work locally but not for the recipient:** use an agreed test route/window and confirm receipt and recovery with a human; never put private endpoints or credentials in committed evidence.

## Migration Plan

Back up the ledger and existing configuration before changing the approved host. Enable only the reviewed testnet recipe for the agreed trial window. After acceptance or failure, return to discovery-only operation, preserve the ledger and evidence, and confirm the timer no longer launches candidate builds. No package migration or registry rollback is involved.

## Open Questions

Which existing host has safe build headroom, and which operator and notification route can participate in the drill? Resolve these at preflight; lack of approval blocks deployment, not local verification.
