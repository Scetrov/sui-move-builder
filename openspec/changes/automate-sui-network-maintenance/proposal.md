## Why

The [testnet maintenance study](../../../studies/testnet-maintenance/README.md) found a World v1 build that works in the official CLI but fails in the published WASM builder, and a newer Sui source pin that fails before WASM can be built. A one-off port does not solve the recurring work: detecting upstream changes, diagnosing drift, and safely releasing what still works.

## What Changes

- Run a containerized canary hourly on one always-on server for the official Sui mainnet, testnet, and devnet release heads. Skip overlapping runs, avoid rebuilding unchanged inputs, and show discovery, validation, and actual npm publication in one Grafana overview.
- Create candidates from a reviewed builder commit with only mechanical dependency updates and committed build inputs. Require a WASM build, bytecode parity with the matching official CLI on pinned exemplars, and passing tests. Keep the previous green release when a candidate fails; compatibility fixes still require review.
- Let the server push an immutable, GPG-signed tag for a green public candidate. The tag triggers the only GitHub Actions phase: independently rebuild from the candidate commit and publish only if all shipped file paths and digests match the server's build.
- Release mainnet and testnet independently through separate opt-in npm channels on one fork package. Devnet is canary-only; `latest` is untouched. Verify recovery from failed builds, interrupted publication, and rollback, and test the final testnet pack in both documented consumers before unattended promotion.

No hosted canary, new build service, automated compat patches, formal SBOM, or chain deployment is in scope.

## Capabilities

### New Capabilities

- `sui-network-maintenance`: Scheduled discovery, reproducible candidate validation, operational visibility, and independently verified npm promotion for supported Sui lanes.

### Modified Capabilities

None.

## Impact

Adds a server container and runbook, candidate input and evidence records, and a signed-tag release workflow replacing the inherited publisher. Reuses the existing tag inventory, prepare/build scripts, parity runner, and verifier recipes. Live rollout requires fork rulesets, GitHub App and signing credentials, Grafana ingestion, and npm package ownership and trusted publishing. No builder API or default network changes are intended.
