#!/usr/bin/env bash
# Run the fixed testnet investigation recipe without overwriting mainnet artifacts.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

stage=${1:-}
network=()
case "$stage" in
  fixtures)
    command=(bash scripts/maintenance/fetch-testnet-fixtures.sh /workspace/.sui-build/testnet-probe/fixtures)
    ;;
  prepare) command=(npm run prepare:wasm) ;;
  lite | full | verification) command=(npm run "build:wasm:prepared:$stage") ;;
  js)
    network=(--network=none)
    command=(sh -ec '
      for pair in lite:index full:full verification:verification; do
        SUI_MOVE_BUILDER_ENTRY="src/${pair#*:}.ts" node_modules/.bin/tsup \
          --out-dir "$SUI_DIST_DIR/${pair%:*}"
      done
    ')
    ;;
  parity)
    network=(--network=none)
    command=(npm run test:maintenance:testnet)
    ;;
  *) printf 'Usage: bash scripts/maintenance/testnet-probe.sh {fixtures|prepare|lite|full|verification|js|parity}\n' >&2; exit 2 ;;
esac

mkdir -p .sui-build/testnet-probe/{home,cargo-home}
podman run --rm "${network[@]}" --userns=keep-id:uid=1000,gid=1000 \
  -v "$PWD:/workspace:rw" \
  -e HOME=/workspace/.sui-build/testnet-probe/home \
  -e CARGO_HOME=/workspace/.sui-build/testnet-probe/cargo-home \
  -e CARGO_BUILD_JOBS=4 \
  -e SUI_BUILD_WORKSPACE_DIR=/workspace/.sui-build/testnet-probe \
  -e SUI_SOURCE_DIR=/workspace/.sui-build/testnet-probe/source \
  -e SUI_DIST_DIR=/workspace/.sui-build/testnet-probe/dist \
  -e SUI_VERSION=1.85.2 \
  -e SUI_TAG=testnet-v1.85.2 \
  -e SUI_COMMIT=e36218779b8cae73cd5cd3bb07d7eef899385fa1 \
  -e SUI_WASM_FASTCRYPTO_REV=a58b2984d6ac827b40c48fc0f2478a46569b5b17 \
  -e SUI_WASM_TOKIO_VERSION=1.54.1 \
  localhost/sui-move-builder-probe:1.85.2 "${command[@]}"
