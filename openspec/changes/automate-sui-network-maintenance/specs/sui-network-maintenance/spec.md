## ADDED Requirements

### Requirement: Hourly discovery of official Sui release heads

The server SHALL attempt discovery hourly and on demand, allowing only one active server run. It SHALL discover mainnet, testnet, and devnet independently from published MystenLabs releases and exact network release tags, ordered by version rather than GitHub's latest flag. It SHALL record the upstream tag and resolved commit and verify the matching official CLI identity and archive checksum before validation. Published prereleases SHALL be observable and testable but SHALL NOT authorize automatic promotion. Drafts and other networks SHALL NOT be selected. For public lanes, discovery SHALL track the highest observable release and the highest publishable stable release separately and validate both when they differ.

#### Scenario: Overlapping hourly tick

- **WHEN** an hourly tick occurs during an active server run
- **THEN** it skips without queuing another run and does not record a successful discovery

#### Scenario: Network release identity changes

- **WHEN** the same version number identifies different commits on two networks
- **THEN** each lane records and validates its own source and CLI identity

#### Scenario: A newer prerelease does not starve a stable candidate

- **WHEN** a public lane has a newer published prerelease and an untested highest stable release
- **THEN** both are eligible for validation, stable validation is prioritized, and only the stable candidate can authorize publication

#### Scenario: A release cannot be verified

- **WHEN** a newly discovered release has a missing or unverifiable CLI asset, a previously observed tag has changed identity or disappeared, or an upstream response cannot be verified
- **THEN** the affected lane reports a blocked or failed discovery without validating the suspect input or advancing its channel

### Requirement: Reproducible candidates from reviewed recipes

The server SHALL prepare a candidate from a reviewed builder revision. The candidate commit SHALL encode the selected Sui pin, checked-in dependency locks, and a manifest identifying the recipe, toolchain, CLI archive checksum, and pinned fixtures. Automation SHALL apply a field-level allowlist against the reviewed base: only approved Sui pin, effective lock, package version, and derived manifest values may change. Toolchain sources, fixtures, scripts, release policy and the allowlist itself SHALL remain controlled by the reviewed base. Final server validation and hosted rebuild SHALL consume committed inputs without resolving replacements or updating locks, reject conflicting overrides, and verify that the effective prepared commit, official CLI identity and public entrypoint pin/version reports agree with the recipe.

#### Scenario: The upstream release needs a compatibility change

- **WHEN** the candidate requires a source, compatibility overlay, fixture, or release-policy change outside the mechanical allowlist
- **THEN** the canary records a blocked candidate and requires a reviewed recipe change before automatic promotion is possible

#### Scenario: A permitted version change carries an unauthorized edit

- **WHEN** a candidate combines a legitimate version bump with a script, workflow, toolchain-source or fixture change, or an environment override conflicts with the committed recipe
- **THEN** validation rejects the candidate even if the builds would otherwise match

#### Scenario: Validation needs to rewrite a lock

- **WHEN** a clean validation checkout cannot build without changing a committed lock or using an unpinned replacement input
- **THEN** validation fails and no compatibility tag is issued for that result

### Requirement: Network-specific WASM acceptance gates

For each changed lane input, the server SHALL use the existing builder and matching official CLI to validate pinned network exemplars under the same environment and build options. Validation SHALL build the WASM profiles, compare ordered modules and bytecode, ordered dependency IDs, digest and applicable lockfile behavior, and run the exemplar tests and configured builder regression gates. Public candidates SHALL also pass packed-artifact checks, including browser loading and existing verifier evidence; moving-head exemplars SHALL NOT replace historical reference checks. Before enabling unattended promotion, rollout SHALL verify the final packed testnet artifact in both documented consumers, including the fully offline Builder Programme worker. Subsequent releases SHALL retain the packed browser gates without requiring both consumer trials on every release.

#### Scenario: A compile does not establish parity

- **WHEN** WASM compiles an exemplar but its bytecode differs from the matching CLI, an expected rejection becomes a success, or a required test fails
- **THEN** the lane is not green and no tag or channel is advanced

#### Scenario: Devnet builds successfully

- **WHEN** devnet passes its applicable checks
- **THEN** the server records the result without a compatibility tag or registry publication

### Requirement: Durable lane state and Grafana observability

The server SHALL persist lane observations, candidate input identities, attempts and outcome stages, last green validation, and last successfully promoted release independently. A single Grafana overview SHALL show one row per lane with observed head, last attempt and failure stage, last validated and published versions, freshness, and evidence links. On later runs the canary SHALL reconcile signed claims against hosted outcomes and npm channel/version integrity, distinguishing awaiting publication, publish failed or blocked, and published. Monitoring SHALL alert after six hours without successful lane discovery or after a signed handoff has no terminal result for six hours; discovery and handoff deadlines SHALL be evaluated outside the canary process. Unchanged inputs SHALL NOT trigger an unnecessary rebuild. Deterministic failures SHALL wait for changed reviewed inputs or an explicit retry; transient retries SHALL be bounded.

#### Scenario: An unchanged head follows a failed port

- **WHEN** discovery succeeds but the same input has a recorded deterministic failure
- **THEN** freshness advances without another build or clearing the recorded failure, and the last green release remains available

#### Scenario: Canary is unavailable

- **WHEN** the server stops reporting or discovery exceeds its freshness threshold
- **THEN** monitoring alerts on staleness rather than reporting the lanes unchanged or healthy

#### Scenario: Server validation is green but hosted verification fails

- **WHEN** a signed testnet candidate fails the independent rebuild comparison
- **THEN** npm is unchanged, Grafana shows publication blocked with hosted evidence, and the mainnet lane can still publish independently

### Requirement: Restricted signed release authorization

The server SHALL authorize a green, release-eligible mainnet or testnet candidate by pushing an immutable annotated tag signed by the dedicated GPG key through the least-privilege GitHub App. The tag SHALL point to the validated candidate commit and bind its network, upstream release, package version, and shipped file digest evidence. The App SHALL be constrained to the fork and intended candidate branches and tag creation, and its credentials and the signing key SHALL be unavailable to build execution.

#### Scenario: Automation tries to widen its write scope

- **WHEN** the App attempts to update a protected branch or replace or delete a compatibility tag
- **THEN** GitHub rejects the operation

### Requirement: Independent rebuild before npm publication

A signed compatibility tag SHALL trigger GitHub Actions release verification, not a scheduled hosted build. Trusted policy outside the candidate commit SHALL independently resolve the exact signed tag, verify its signer, immutable claim, reviewed base and field-level candidate diff, and bind the tag object and candidate commit to the hosted build and artifact digest. Trigger signals SHALL NOT choose publication inputs or execute publishing policy. Actions SHALL rebuild and check the candidate without registry write authority, and SHALL require the same set of shipped paths and per-file digests as the server result. Only a separate publishing stage SHALL receive npm write authority, and it SHALL publish the verified hosted build without rebuilding it.

#### Scenario: Untrusted authorization

- **WHEN** a tag has the wrong signer, has an invalid receipt, or references a commit outside the allowed recipe and change rules
- **THEN** it cannot authorize publication

#### Scenario: An untrusted signal names another artifact

- **WHEN** a forged or replayed trigger supplies a tag, commit, or artifact that does not belong to its verified signed handoff
- **THEN** it does not authorize publication, even if the substituted artifact is valid for another release

#### Scenario: Rebuilt package contents differ

- **WHEN** the hosted rebuild adds, removes, or changes any shipped file even though its tests pass
- **THEN** publication is blocked and the lane's prior channel assignment remains unchanged

### Requirement: Independent, recoverable npm promotion

Mainnet and testnet SHALL share one npm package and a collision-free version sequence, with independent opt-in `sui-mainnet` and `sui-testnet` channels. Immediately before moving a channel, the protected publisher SHALL verify both the highest publishable official release and the newest authorized candidate for it using immutable signed lane claims ordered by reserved builder version. Unknown freshness or conflicting evidence SHALL block advancement. A controlled rollback SHALL establish a durable lane hold before changing the channel; discovery and validation may continue, but promotion and retry SHALL honor the hold until an operator lifts it or explicitly approves a replacement. Devnet SHALL NOT publish, and automation SHALL NOT move `latest`. A failed or superseded candidate SHALL NOT displace the previous green version. Publication retries SHALL reconcile immutable registry versions and their integrity before making a write.

#### Scenario: One public lane goes red

- **WHEN** mainnet or testnet fails validation and the other lane has its newest eligible candidate verified
- **THEN** the passing lane can advance without moving the failing lane's channel

#### Scenario: A newer eligible head supersedes a candidate

- **WHEN** a new eligible lane head is known before the older candidate advances the channel
- **THEN** the older candidate does not advance that channel, even if its immutable version already exists

#### Scenario: A newer fix targets the same upstream release

- **WHEN** a newer authorized candidate for the same upstream release exists before channel advancement
- **THEN** the older candidate cannot advance the channel

#### Scenario: A rollback is not retried as an incomplete release

- **WHEN** an operator rolls a lane back and the hourly canary runs or the older publishing workflow is replayed
- **THEN** the lane hold preserves the rollback and does not affect the other public lane

#### Scenario: Interrupted promotion resumes

- **WHEN** npm already has the expected immutable version and integrity but its lane channel was not advanced
- **THEN** a retry verifies the existing package and completes only the missing promotion step if the candidate remains eligible, without allocating a second version
- **AND** a conflicting registry integrity stops promotion instead of overwriting or silently skipping the conflict
