# Fixed Sui lane verification

Use rootless Podman on Linux x86-64. Run from a disposable builder checkout without release credentials. The fixed fixture pins are acceptance examples, not moving release heads. Install the JavaScript dependencies with `npm ci --ignore-scripts` inside the matching image. Do not share `dist`, package caches, or CLI homes between concurrent builds.

## Mainnet and testnet

```sh
podman build --platform linux/amd64 -f scripts/maintenance/Containerfile.baseline \
  -t localhost/sui-move-builder-baseline:1.71.1 .
podman build --platform linux/amd64 -f scripts/maintenance/Containerfile.testnet \
  -t localhost/sui-move-builder-probe:1.85.2 .
```

The images verify the official CLI archives and the Binaryen checksum. The versioned image recipes are for local qualification; system packages obtained from Debian repositories are not frozen release inputs.

For mainnet, use the baseline image with `--userns=keep-id:uid=1000,gid=1000 -v "$PWD:/workspace:rw"`. Run `npm run prepare:wasm`, the prepared lite/full builds, `npm run build:js`, and `npm run test:maintenance:mainnet` serially. The fixture uses the pristine Sui checkout's Basics example and local framework packages.

For testnet, run the fixed recipe serially. `fixtures` acquires the exact World and framework Git trees; `parity` disables container networking and uses those snapshots for CLI and WASM.

```sh
for stage in fixtures prepare lite full verification js parity; do
  bash scripts/maintenance/testnet-probe.sh "$stage" || exit
done
```

The World gate checks currency and core, the flagged inventory build, the unflagged dependency-policy rejection, and full core root tests. It selects the `testnet` environment, not `test`. On the newer compiler API, custom `[warnings]` and `[lints]` manifest settings are rejected rather than ignored.

## Devnet

Use the baseline image (both Sui commits select Rust 1.92) with the separately checksum-verified devnet CLI. Extract only the CLI after validating its official archive:

```sh
p=.sui-build/maintenance-inputs/devnet
mkdir -p "$p" .sui-build/devnet-probe/home .sui-build/devnet-probe/cargo-home
curl -fLsS --retry 3 \
  https://github.com/MystenLabs/sui/releases/download/devnet-v1.71.0/sui-devnet-v1.71.0-ubuntu-x86_64.tgz \
  -o "$p/cli.tgz"
printf '%s  %s\n' 69815ad7a3c761942126aaefdb9a47549c5e86fe3e0e8fe0718ca700f45666fd \
  "$p/cli.tgz" | sha256sum --check - && tar -xzf "$p/cli.tgz" -C "$p" ./sui
```

Mount the verified `sui` at `/usr/local/bin/sui:ro` and the checkout at `/workspace:rw`. Use `--userns=keep-id:uid=1000,gid=1000` and set these container environment variables for every step:

```text
HOME=/workspace/.sui-build/devnet-probe/home
CARGO_HOME=/workspace/.sui-build/devnet-probe/cargo-home
SUI_BUILD_WORKSPACE_DIR=/workspace/.sui-build/devnet-probe
SUI_SOURCE_DIR=/workspace/.sui-build/devnet-probe/source
SUI_DIST_DIR=/workspace/.sui-build/devnet-probe/dist
SUI_VERSION=1.71.0
SUI_TAG=devnet-v1.71.0
SUI_COMMIT=a3cc4467c9de48410a01fc2b6f3c1bff48780e5f
```

Run `npm run prepare:wasm`, then `npm run build:wasm:prepared:lite` and `npm run build:wasm:prepared:full`. Bundle the two profiles into the isolated output and run the fixture with `--network=none`:

```sh
SUI_MOVE_BUILDER_ENTRY=src/index.ts node_modules/.bin/tsup --out-dir "$SUI_DIST_DIR/lite"
SUI_MOVE_BUILDER_ENTRY=src/full.ts node_modules/.bin/tsup --out-dir "$SUI_DIST_DIR/full"
npm run test:maintenance:devnet
```

The fixture uses an offline `devnet` environment label and a local dependency explicitly pinned with `use-environment = "testnet"`. It tests lockfile semantics, not a live devnet chain or publication.
