## Why

The [testnet maintenance study](../../../../studies/testnet-maintenance/README.md) found a World v1 build that works in the official CLI but fails in the published WASM builder, and a newer Sui source pin that fails before WASM can be built. A reproducible, read-only check can expose that drift before any release decision.

## What Changes

- Discover official mainnet, testnet, and devnet releases and validate them on demand in an isolated container. Keep stable and prerelease observations separate and report blocked inputs without rebuilding unchanged candidates.
- Use reviewed builder commits, frozen dependency locks, matching checksum-verified official CLIs, and pinned fixtures. Require WASM builds, lane parity, and regression checks; new mainnet and testnet pins and verifier routing still require a reviewed base.
- Run offline policy tests in ordinary PR CI and replace inherited npm publishing with read-only verification. Qualify the frozen recipes from fresh exports without signing or publishing.

Deployment of an hourly timer and Grafana, live signed-tag handoff, registry credentials, npm promotion and rollback, and the final downstream rollout trials are separate work. This phase does not enable them.

## Capabilities

### New Capabilities

- `sui-network-maintenance`: On-demand release discovery and credentialless verification of frozen Sui maintenance candidates.

### Modified Capabilities

None.

## Impact

Reuses the existing tag inventory, prepare/build scripts, parity runner, and verifier recipes. Adds frozen candidate inputs, local verification evidence, and PR policy checks. No builder API, default network, or npm channel changes are intended.
