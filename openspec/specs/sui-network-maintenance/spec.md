# sui-network-maintenance Specification

## Purpose

TBD - created by archiving change automate-sui-network-maintenance. Update Purpose after archive.

## Requirements

### Requirement: On-demand discovery of official Sui release heads

The local verifier SHALL discover mainnet, testnet, and devnet independently from published MystenLabs releases and exact network tags, ordered by version rather than GitHub's latest flag. It SHALL record the upstream tag and resolved commit and verify the matching official CLI identity and archive checksum before validation. Drafts and other networks SHALL NOT be selected. Stable releases and published prereleases SHALL be observed separately.

#### Scenario: Network release identity changes

- **WHEN** the same version number identifies different commits on two networks
- **THEN** each lane records and validates its own source and CLI identity

#### Scenario: A newer prerelease does not starve a stable candidate

- **WHEN** a lane has a newer published prerelease and an untested highest stable release
- **THEN** both are eligible for validation, and stable validation is prioritized

#### Scenario: A release cannot be verified

- **WHEN** a release has a missing or unverifiable CLI asset, a previously observed tag changes identity or disappears, or an upstream response cannot be verified
- **THEN** the affected lane reports a blocked or failed discovery without validating the suspect input

### Requirement: Reproducible candidates from reviewed recipes

The candidate SHALL encode the selected Sui pin, committed dependency locks, and a manifest identifying the reviewed builder revision, toolchain, CLI archive checksum, and pinned fixtures. A field-level allowlist SHALL permit only approved lock changes, package version, derived manifest values, and a devnet Sui pin change. For mainnet and testnet, the reviewed base SHALL already contain the exact Sui pin, current verifier metadata, and corresponding CLI pipeline references. Validation SHALL consume the frozen inputs without resolving replacements or updating locks and verify the prepared commit, CLI identity, and exposed WASM version reports against the independently supplied recipe.

#### Scenario: A new mainnet or testnet release has no reviewed pin

- **WHEN** a mainnet or testnet candidate names a different Sui version, tag, or commit from its reviewed base
- **THEN** the candidate is rejected until the exact pin and associated verifier inputs are reviewed together

#### Scenario: A permitted version change carries an unauthorized edit

- **WHEN** a candidate combines a legitimate version bump with a change outside the allowlist, or an environment override conflicts with the frozen recipe
- **THEN** validation rejects the candidate even if the builds would otherwise match

#### Scenario: Validation needs to rewrite a lock

- **WHEN** a clean validation checkout cannot build without changing a committed lock or using an unpinned replacement input
- **THEN** validation fails

### Requirement: Network-specific WASM acceptance gates

Read-only qualification SHALL use fresh credentialless exports of the selected frozen recipes, checksum-verified matching CLIs, and pinned network exemplars. It SHALL build the required WASM profiles and compare ordered module bytecode, ordered dependency IDs, digest, applicable lockfile behavior, and root test results. Mainnet and testnet SHALL pass the configured release, audit, browser, and affected legacy verifier gates and the local packed-artifact checks. Devnet SHALL pass the configured semantic suite, including the legacy verifier artifacts that suite uses. Qualification SHALL record build time, disk usage, cache conditions, and gate outcomes.

#### Scenario: A compile does not establish parity

- **WHEN** WASM compiles but its bytecode differs from the matching CLI, the expected World dependency-policy rejection becomes a success, or a required gate fails or is skipped
- **THEN** the lane is not green

#### Scenario: Devnet builds successfully

- **WHEN** devnet passes its applicable checks
- **THEN** the verifier records the result without creating a release pack or publishing it

### Requirement: Local lane state and bounded retries

The on-demand verifier SHALL serialize attempts and persist lane observations, input identities, attempt outcomes, and the last green validation independently. Unchanged inputs SHALL NOT trigger unnecessary rebuilds. Deterministic failures SHALL wait for changed reviewed inputs or explicit retry, and transient retries SHALL be bounded.

#### Scenario: An unchanged head follows a failed port

- **WHEN** discovery succeeds but the same input has a recorded deterministic failure
- **THEN** the observation is updated without another build or clearing the recorded failure, and the last green validation remains available

#### Scenario: An on-demand attempt overlaps another run

- **WHEN** an on-demand attempt starts during an active verification run
- **THEN** it skips without queuing another run or recording a successful discovery

### Requirement: Read-only CI and release workflows

Ordinary pull-request CI SHALL run offline maintenance policy and metadata checks with read-only permissions. The inherited npm publisher SHALL be disabled. Neither a verification result nor any retained release verification workflow SHALL sign or push a compatibility tag, obtain npm write authority, or change a package version or channel in the registry.

#### Scenario: A candidate passes all validation

- **WHEN** a local or CI candidate passes every check
- **THEN** the outcome is verification evidence only, and GitHub release refs and npm channels remain unchanged
