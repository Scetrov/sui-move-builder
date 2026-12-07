## Why

Testnet’s frozen World fixture passes locally, but a local replay does not prove that a scheduled build finishes without disrupting its host or that anyone notices when verification stops. Prove those two things before giving automation release authority.

## What Changes

- Qualify one hourly, credentialless testnet candidate build on an approved host. Verify that the next unchanged tick refreshes discovery without another build.
- Use the existing dashboard, ledger, build log, and external alert evaluator to distinguish a green build, a failed candidate with fresh discovery, and missing or stale discovery. Demonstrate notification delivery and recovery.
- Keep other lanes discovery-only for this trial. Defer live signed-tag handoff, npm publication, promotion, and rollback to separate approvals. Do not change the default Sui pin or any npm channel.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sui-network-maintenance`: Add operational acceptance for a scheduled, read-only testnet trial alongside the existing on-demand verification requirements.

## Impact

Reuse the maintenance timer, reviewed runner, frozen validation gates, and Prometheus/Grafana assets. Expected changes are limited to deployment configuration, the runbook, trial evidence, and any narrow gap the trial demonstrates. No new service, package dependency, public API, or release credential is required.
