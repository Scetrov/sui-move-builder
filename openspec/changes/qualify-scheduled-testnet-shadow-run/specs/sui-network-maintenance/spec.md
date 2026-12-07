## ADDED Requirements

### Requirement: Scheduled testnet shadow qualification

The operator SHALL qualify a timer-triggered build of one reviewed testnet candidate on an approved, resource-bounded host without release credentials. Mainnet and devnet SHALL remain discovery-only during the trial. The trial SHALL NOT sign or push a release tag, publish a package, change an npm channel, or change the builder’s default pin.

#### Scenario: Capacity or reviewed inputs are unavailable

- **WHEN** the host lacks agreed headroom, or no independently approved recipe matches the selected testnet release
- **THEN** the trial does not launch a candidate build and records the blocker without substituting inputs or weakening checks

#### Scenario: A scheduled candidate completes

- **WHEN** the hourly timer selects an eligible testnet candidate with changed inputs
- **THEN** the existing frozen gates run from a clean export with verified inputs and the operator can trace a successful result to the candidate SHA, upstream tag and SHA, runtime and CLI identities, gate results, resource observations, and canonical pack digest

#### Scenario: An unchanged tick follows success

- **WHEN** the next hourly discovery succeeds with the same release and reviewed inputs
- **THEN** discovery freshness advances without another build, and the successful attempt and its evidence remain available

### Requirement: Observable shadow failures and recovery

The trial SHALL demonstrate that discovery freshness and candidate outcome are independently visible and that missing or stale discovery can notify an operator without relying on the verifier process.

#### Scenario: Discovery is fresh but a build fails

- **WHEN** a controlled trial attempt fails after successful discovery
- **THEN** the operator can identify the failed lane, stage, and evidence from the monitoring view without mistaking the last green validation for the new outcome

#### Scenario: Discovery stops reporting and recovers

- **WHEN** the external evaluator sees a missing lane discovery metric or one at least six hours stale in the trial, and healthy reporting subsequently resumes
- **THEN** the agreed receiver delivers the alert to the operator and the operator can verify that it resolves; unrelated lanes and monitoring remain unaffected
