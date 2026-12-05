# Handoff: automate-sui-network-maintenance

OpenSpec progress: 7/15. The fixed-lane parity, frozen input policy, and release discovery tasks are complete. No maintenance changes have been pushed, no package has been published, and no hosted or Grafana resources have been applied.

## Local acceptance evidence

- Read [lane fixture pins](lane-fixtures.md) and [fixed lane verification](../../../scripts/maintenance/README.md) for rebuildable inputs. Mainnet Basics, testnet World currency/core/inventory, and the devnet fixture passed with the three matching official CLIs. The World negative inventory case rejects without the flag; flagged bytecode, dependency IDs, digest and lock bytes match. Full root outputs match, including World core. The devnet dependency lock retains its selected `testnet` dependency environment.
- Mainnet `release:check`, `test:audit`, `test:browser`, and both fresh historical verifier proofs passed. The classic verifier does not add the unused Fastcrypto VDF patch to its older workspace; with it, Cargo 1.88 intermittently changed only the `patch.unused` order under strict locking. Locked profiles and both legacy routes passed without weakening `--locked`.
- Two fresh local baseline workspaces rebuilt current and legacy artifacts from the same captured locks with matching patch-state SHA, CLI and lite/full/verification version evidence. Their 41 packed paths all had identical digests (`91637041041fbada421a4f1f7dff72dbb4883dc08d866bcd459bd04df31153da`); these rehearsals used the original package identity and are not GitHub-hosted evidence. The second used a warm download cache and took 16:26, with an 8.5 GiB checkout. The renamed `@scetrov/sui-move-builder` pack has 41 verified files and passed ESM/CJS smoke tests after offline installation.
- Real read-only shadow discovery selected mainnet and testnet `1.85.2` and devnet `1.85.0`; the moving-head build matrix is not qualified. On-demand shadow runs and test doubles exercised overlap, unchanged inputs, bounded retry, deterministic rejection, recipe changes and durable ledger state. Unit syntax validation passed, but an hourly service was not installed on an operator host.
- Prometheus rule tests passed for stale/missing discovery, a dropped handoff and blocked publication. The dashboard and rules are local files; no Grafana datasource, dashboard render or external notifications have been demonstrated.
- Actual signed-tag verification against a disposable public-only keyring passed, as did negative artifact-binding and registry-policy tests. The inherited Release publisher is replaced with a permissionless signal and protected read-only rebuild/check jobs; workflow lint passed. The hosted jobs have not executed on the fork.

## Maintenance host

The operator designated Habiki, configured declaratively in `~/source/nixos`, as the maintenance host. A read-only SSH check found x86-64, rootless Podman available to `scetrov`, approximately 2.6 TiB free on `/`, and no installed `sui-maintenance.timer`. The `scetrov` user did not have systemd lingering enabled. The host configuration belongs in the NixOS/Ansible workflow; do not assume the generic user-unit installation is the deployment procedure. Use an explicitly reviewed canary revision for deployment; a local checkpoint alone does not qualify a moving-head candidate.

## Deployment blockers

[Operations](../../../scripts/maintenance/OPERATIONS.md) explains the local timer, evidence, receipt import and recovery paths. Provision the approved host and hosted image, reviewed moving-head candidates, fork protections, scoped GitHub App, dedicated signing key and Grafana routing. The npm fork package was absent when queried; ownership/bootstrap and independent npm trusted-publisher permissions for `npm publish` and `npm dist-tag` require operator approval and verification. No npm mutation adapter is enabled. The running-head no-write trial, live two-lane acceptance and offline consumer acceptance remain open.
