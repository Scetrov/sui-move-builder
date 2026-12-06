# Lane fixture pins and native controls

These are fixed fixture qualification releases, not moving heads or claims of WASM support. All CLI versions below are from the official `sui-<tag>-ubuntu-x86_64.tgz` assets of the matching [MystenLabs/sui releases](https://github.com/MystenLabs/sui/releases). Each checksum is the SHA-256 in the release asset metadata; the downloaded archives were checked before use, and the CLI commit suffixes were checked against the tag commits.

| Lane    | Release tag       | Sui commit                                 | CLI identity          | Archive SHA-256                                                    |
| ------- | ----------------- | ------------------------------------------ | --------------------- | ------------------------------------------------------------------ |
| Mainnet | `mainnet-v1.71.1` | `2f5992f189cd24445cd010ccf0aa7ff418ff93b1` | `1.71.1-2f5992f189cd` | `ca6bc791596d5def88500b653b5db718e72dd0d2b58039ad118f74ef9e6761a5` |
| Testnet | `testnet-v1.85.2` | `e36218779b8cae73cd5cd3bb07d7eef899385fa1` | `1.85.2-e36218779b8c` | `674cd6c45b025242be13d70dc97e13924f1ac161ea1e5be048d28f02994c046f` |
| Devnet  | `devnet-v1.71.0`  | `a3cc4467c9de48410a01fc2b6f3c1bff48780e5f` | `1.71.0-a3cc4467c9de` | `69815ad7a3c761942126aaefdb9a47549c5e86fe3e0e8fe0718ca700f45666fd` |

Use separate disposable checkouts and CLI homes. The build command is `sui move build -p <root> --build-env <lane> --dump-bytecode-as-base64 --no-tree-shaking`, with `--with-unpublished-dependencies` only for the flagged case. Run root tests with `sui move test -p <root> -e <lane>`. Counts below are native control results for the fixed releases, not expected values to substitute for CLI output during future parity comparisons.

- **Mainnet:** `examples/move/basics` and its local framework packages from the mainnet Sui commit in the table, without rewriting its legacy manifest. Offline CLI build generated `Move.lock` and returned five ordered modules, two dependency IDs, and a 32-byte digest. Root tests passed 1/1.
- **Testnet:** `contracts/{currency,core,inventory}` from [World v1.1.23](https://github.com/evefrontier/world-contracts/tree/e1fc7a717326bc921351b5a0380367208fa8c964), commit `e1fc7a717326bc921351b5a0380367208fa8c964` (MIT, CCP ehf.). Preserve the local sibling layout and the lock-pinned Sui/MoveStdlib commit `2a0becb2fcc6989e492981104af67f62f2c9511a`. Respect the `testnet` environment, not the `test` alias. The matching CLI built `currency` (one module), `core` (14), and flagged `inventory` (26). Each returned two dependency IDs and a 32-byte digest. All three original root locks remained byte-identical, and `core` tests passed 165/165. **Negative control:** unflagged `inventory` exited 1 and named unpublished dependencies `core, creation, power, variant`; the flagged build must pass with the same inputs.
- **Devnet:** materialize the [local probe](../../../../test/integration/fixtures/maintenance/devnet/) as `<scratch>/devnet_probe` alongside `<scratch>/crates/sui-framework/packages/move-stdlib` from the devnet Sui commit in the table. The CLI's built-in environments are mainnet and testnet, so the manifest declares an offline test environment named `devnet` with fixture ID `2`, not a claim about a live chain ID. It explicitly selects the `testnet` environment of the local, pinned MoveStdlib as a dependency of that root. Offline CLI build generated `Move.lock` and returned one module, one dependency ID, and a 32-byte digest; root tests passed 1/1 and left the generated lock unchanged.

## WASM qualification

The [fixed lane recipes](../../../../scripts/maintenance/README.md) reproduce all three gates with matching CLIs and prepared WASM. Lite and full compare ordered module bytes, ordered dependency IDs, digest and lockfile bytes. Full compares root test output. The World fixture also requires the CLI and WASM to reject unflagged inventory and compares the flagged build without normalizing bytecode. On devnet, the generated and reused lock preserve `use_environment = "testnet"` for MoveStdlib.

The devnet probe also covers the modern compatibility path at `devnet-v1.85.0` (`bcea4aef9cda79054105a507ec6e9d9d28352ebf`). The local frozen recipe is `e8d6461ab390b4d708a0b1cc2423841ffe086fff`, based on `f868bd92fb392e75a431f361ea2578ab61831007`; it does not replace the fixed v1.71.0 gate. To replay it, use the [frozen qualification procedure](../../../../scripts/maintenance/OPERATIONS.md#qualify-a-reviewed-recipe-without-writes) with the exact recipe, independently supplied manifest, and official CLI archive (SHA-256 `55cc7b2c7ffb550130d301a3ed6e1836909c39643a025332549c4cd4436489f5`). A parity-only replay of prepared artifacts must use the same workspace path and frozen WASM overrides and is not a cold qualification.

## Frozen no-write qualification

The selected candidates pass from clean exports in credentialless rootless Podman. Each uses a fresh checkout and container, with no host build cache mounts; the pinned image can supply its own caches. Disk figures are end-of-run checkout sizes, not peak measurements. The lite, full, and verification runtime versions match the official CLI version on every lane.

| Lane    | Frozen candidate                           | Sui CLI               | Wall time | Checkout |
| ------- | ------------------------------------------ | --------------------- | --------- | -------- |
| Mainnet | `bfba63203b2f79bad672ddcbef0805852863c24c` | `1.85.2-e36218779b8c` | 17m 10s   | 9.39 GiB |
| Testnet | `9065d0140646d94c0b321c423bfc13f0673b5476` | `1.85.2-e36218779b8c` | 17m 17s   | 9.39 GiB |
| Devnet  | `e8d6461ab390b4d708a0b1cc2423841ffe086fff` | `1.85.0-bcea4aef9cda` | 15m 11s   | 9.13 GiB |

All lanes pass their matching CLI parity gate. Mainnet and testnet also pass release, audit, browser, and affected legacy verifier gates. Their 41-file packs match the canonical content digests `e6cd0799bcae642f1bdc2cea8ce2041c7ab83407237aec4e28b053709c98372e` (mainnet) and `03b6eaf2c1b16b3deb4fc5c16c7dcd010640d0e6a88fb54555f307ae15d68132` (testnet). Devnet passes the semantic suite and produces no release pack. The manifests, logs, and packs are local evidence under `.sui-build/read-only-qualification.5r8JKK/`; no release tags or registry writes are involved.

The mainnet baseline also passes `release:check`, `test:audit`, `test:browser` and the fresh `apps-kiosk` and `deeptrade` historical proofs. These fixed checks do not certify newer moving heads, independent hosted builds, or consumer deployments.
