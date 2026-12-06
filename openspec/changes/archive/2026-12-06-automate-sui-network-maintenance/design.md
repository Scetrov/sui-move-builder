## Context

The maintenance lanes need to distinguish upstream compatibility drift from failures caused by the wrong CLI, dependency inputs, or build environment. Existing build machinery and fixed fixtures already cover the required comparisons; use them before introducing any release infrastructure.

## Goals / Non-Goals

- Qualify mainnet, testnet, and devnet candidates locally with verifiable inputs and record why a lane passed, failed, or was not rebuilt.
- Keep the inherited npm publisher disabled and run policy checks in ordinary pull-request CI with read-only permissions.
- Do not deploy an hourly timer or Grafana, authorize a live signed-tag handoff, configure release credentials, write to npm, or rehearse an actual rollback in this phase.

## Decisions

1. **Discover and validate on demand.** Reuse official release inventory and exact-tag lookup. Order releases numerically within each lane, prioritize the highest stable release when a newer prerelease is also observed, and reject unverifiable release identity or CLI assets. Use the local ledger to keep the last green result and avoid rebuilding unchanged inputs. Bound overlap and transient retries without retrying deterministic drift until reviewed inputs change or an operator explicitly retries.
2. **Build from reviewed, frozen inputs.** Keep the builder revision, Sui pin, toolchain/image digests, CLI checksum, fixtures, and effective locks in the recipe and verify the candidate against independently supplied expectations. Public-lane pins and verifier routing belong in the reviewed base. Allow only the reviewed mechanical changes, reject conflicting overrides, and verify the prepared SHA and exposed runtime versions. Use a fresh export in a credentialless container, with no shared release credentials or publication authority.
3. **Keep the established gates.** Compare ordered module bytecode and dependency IDs, digest, lockfiles, and root test results against the matching official CLI. Include the expected World dependency-policy rejection, regression, audit, browser and affected legacy verifier checks, and local packed-file checks for mainnet and testnet. Use local evidence, not deployment telemetry, to record status, elapsed build time and disk usage.
4. **Keep CI read-only.** Ordinary pull requests run the offline maintenance policy and metadata checks. Any retained release verification workflow only verifies; it has no registry credentials, OIDC publishing permission, or write step. Local authorization and artifact-binding tests do not establish that a live GitHub handoff is configured or approved.

## Risks / Trade-offs

- A cached parity replay validates comparisons but not fresh build reproducibility; qualification starts from clean exports and records cache conditions, runtime, and disk use.
- The on-demand path gives no external freshness alert or deployed availability guarantee. A failed or skipped attempt is not evidence of a healthy or current lane.
- A green local pack is compatibility evidence, not release authorization. A later rollout must separately demonstrate protected immutable handoff, independent rebuild equivalence, credential isolation, channel advancement and rollback, and downstream consumer acceptance.
