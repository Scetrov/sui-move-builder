## 1. Preflight and isolation

- [x] 1.1 Agree the host, resource limits, stop conditions, trial window, and alert receiver with the operator. Measure current headroom and record a go/no-go decision. If no host is safe, keep discovery-only operation and leave deployment tasks open.
- [x] 1.2 Verify the exact launcher and eligible testnet recipe, fixture hashes, official CLI checksum, effective locks, and pinned image availability. Back up state and configuration; confirm isolated trial failure tests cannot change the production ledger. Confirm no release credentials or other lane recipes are available to the build.

## 2. Scheduled shadow build

- [ ] 2.1 Exercise the existing maintenance policy tests, then enable the approved timer configuration and observe a real scheduled run. Record timer and attempt identity, candidate and upstream commits, matching CLI/runtime versions, World parity and regression results, pack digest, elapsed time, and measured resource use. Only count the frozen validation as green if all required gates pass.
- [ ] 2.2 Observe the next unchanged hourly tick. Compare the ledger and logs to show discovery advanced with no second build or changed green evidence. If the upstream head changed, record that result and wait for an unchanged pair rather than forcing the test.

## 3. Alert delivery and closeout

- [ ] 3.1 Run the existing alert rule tests. Using isolated trial data, show fresh discovery alongside a failed candidate and its evidence; exercise missing or six-hour-stale discovery through the external evaluator and approved notification route. Confirm operator receipt and resolution when healthy data returns.
- [ ] 3.2 Return to discovery-only configuration, retain the ledger and evidence, and verify no release refs, default pin, or npm channels were changed by the trial. Update `scripts/maintenance/OPERATIONS.md` with the verified procedure and record redacted evidence references and any remaining blockers; do not mark an undelivered alert or unexecuted scheduled gate complete.
