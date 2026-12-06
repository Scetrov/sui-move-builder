## 1. Baseline and reproducible candidates

- [x] 1.0 Build and smoke-test a rootless Podman baseline image for Linux x86-64. Use a digest-pinned base, the pinned upstream Rust toolchain with `wasm32-unknown-unknown`, checksum-verified Sui CLI matching the repository pin, and the existing npm lockfile and Binaryen pin. Run against a disposable checkout without release credentials; verify CLI identity, the Rust target, and dependency installation before running the baseline gates in 1.1.
- [x] 1.0a Fix the baseline TypeScript error in verifier asset URL parsing. Make the invalid-URL exit explicit without changing validation behavior, then rerun `npm run typecheck` in the Podman baseline.
- [x] 1.0b Repair the classic verifier's Cargo lock pins: preserve its pinned `mio` version and align `proptest` with the active WASM lock. Rebuild both legacy routes and rerun the configured release checks before accepting the baseline.
- [x] 1.1 Reproduce the clean repository pin with its checksum-verified, matching CLI; record version exports and baseline gates. Select pinned World v1 testnet cases and one exemplar each for mainnet and devnet, with matching official CLIs and an explicit dependency-policy rejection case. See [lane fixture evidence](lane-fixtures.md).
- [x] 1.2 Add the lane exemplar cases to the existing runner. Verify ordered modules/bytecode, dependency IDs, digest, lockfile behavior, and full root test behavior against the CLI; keep existing semantic, browser, and historical verifier gates. Update the representative scripts and `AGENTS.md` verification list as required, and run its documentation checks.
- [x] 1.3 Implement the field-level candidate diff, build-input manifest and lock capture from a reviewed recipe. Verify effective patch-state SHA, CLI identity and lite/full/verification versions in both frozen validations. Test a conflicting override, unpinned input, changed lock, and a version bump combined with unauthorized script, workflow, toolchain-source or fixture changes.

## 2. On-demand verification and policy CI

- [x] 2.1 Reuse tag inventory for exact three-lane release discovery and CLI/commit verification. Test numeric ordering, a newer prerelease alongside an untested stable release, unrelated networks, identical versions with different commits, moved tags, and missing or unverifiable assets.
- [x] 2.2 Exercise the on-demand verifier locally with an overlap lock, serial builds, resource bounds, and a backed-up ledger. Verify unchanged inputs, bounded transient retry, blocked deterministic drift, and retry after a reviewed recipe change. Record evidence and the limits of the discovery window.
- [x] 2.3 Validate the ordinary PR workflow definition and run its offline policy and metadata checks locally. Inspect workflow permissions and commands to confirm the inherited publisher is disabled and no verification workflow can sign or push a release tag, request npm publishing credentials, or write to the registry.

## 3. Local artifacts and acceptance

- [x] 3.1 Verify local packed mainnet and testnet artifacts include the public entrypoints and routed verifier assets, with canonical shipped-file digests. Confirm devnet produces no release pack.
- [x] 4.1 Run a fresh no-write qualification from clean exports of the selected mainnet, testnet, and devnet frozen recipes using the matching checksum-verified CLIs. Record cache conditions, wall time, disk usage, runtime identities, gate outcomes, and public-lane pack evidence. Run parity on all lanes, release, audit, browser, and affected legacy proofs on mainnet and testnet, and the semantic suite on devnet; do not count a CLI mismatch or skipped gate as a pass.
- [x] 4.3 Verify the local runbook for on-demand qualification, locating evidence, and restoring the local ledger. State which operator-dependent checks are deferred.

Confirm the first hosted result for the ordinary PR workflow after the branch is pushed.

## Deferred rollout

Deployment of the scheduled timer, Grafana and external freshness alerts, live signed-tag handoff and protections, independent hosted rebuild equivalence, npm version reservation and promotion, rollback with durable lane holds, and the final two-consumer testnet trial require separate approval and verification.
