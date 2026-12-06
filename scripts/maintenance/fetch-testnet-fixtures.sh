#!/usr/bin/env bash
# Acquire test data, not the compiler checkout. Verify before snapshot use.
set -euo pipefail
if (( $# != 1 )); then
  printf 'Usage: bash scripts/maintenance/fetch-testnet-fixtures.sh FIXTURES_DIR\n' >&2
  exit 2
fi
mkdir -p -- "$1"
cd -- "$1"
world=e1fc7a717326bc921351b5a0380367208fa8c964
framework=2a0becb2fcc6989e492981104af67f62f2c9511a
if [[ ! -d world/.git ]]; then
  git init world
  git -C world fetch --depth 1 https://github.com/evefrontier/world-contracts.git "$world"
  git -C world checkout --detach FETCH_HEAD
  git -C world update-ref refs/heads/fixture HEAD
fi
test "$(git -C world rev-parse HEAD)" = "$world"
if [[ ! -d framework/.git ]]; then
  git init framework
  git -C framework fetch --depth 1 https://github.com/MystenLabs/sui.git "$framework"
  git -C framework sparse-checkout set crates/sui-framework/packages
  git -C framework checkout --detach FETCH_HEAD
  git -C framework update-ref refs/heads/fixture HEAD
fi
test "$(git -C framework rev-parse HEAD)" = "$framework"
