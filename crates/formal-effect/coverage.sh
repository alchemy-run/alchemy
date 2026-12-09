#!/usr/bin/env bash
# How much of the engine the Domain tests run, held to a least.
#
# Builds the engine so that it counts what it runs, runs the tests of `packages/domain` and of
# the bank example on that build, and fails where less of it was run than the numbers below.
# A change that adds code no test runs takes the numbers down, and is stopped here.
#
#   crates/formal-effect/coverage.sh
#
# Needs `llvm-tools`, which `crates/rust-toolchain.toml` asks rustup for, and z3.
set -euo pipefail

# The least of each that has to be run, in percent. Raise them as the tests reach more.
#
# The engine that writes a model out for a TLA+ checker is run by one test, which needs the
# checker: `WARPSPEC` names its program. Without it that test is skipped, a tenth of the
# engine is not run, and the least is what the rest of the tests reach.
if [ -n "${WARPSPEC:-}" ]; then
  LINES=87
  FUNCTIONS=92
  REGIONS=85
else
  LINES=76
  FUNCTIONS=79
  REGIONS=74
fi

crate=$(cd "$(dirname "$0")" && pwd)
crates=$(dirname "$crate")
root=$(dirname "$crates")
cd "$crates"

host=$(rustc -vV | sed -n 's/^host: //p')
tools="$(rustc --print sysroot)/lib/rustlib/$host/bin"
if [ ! -x "$tools/llvm-profdata" ]; then
  echo "llvm-profdata is not installed: rustup component add llvm-tools" >&2
  exit 2
fi

RUSTFLAGS="-C instrument-coverage" CARGO_TARGET_DIR="$crates/target/coverage" \
  cargo build --release --locked
engine="$crates/target/coverage/release/formal-effect"

profiles=$(mktemp -d)
trap 'rm -rf "$profiles"' EXIT
export LLVM_PROFILE_FILE="$profiles/%p-%m.profraw"
export FORMAL_EFFECT_BINARY="$engine"
# The build that counts is slower, and a test that fails on it is a test that fails.
(cd "$root/packages/domain" && pnpm exec vitest run --testTimeout 600000)
(cd "$root/examples/cloudflare-domain/packages/domain" && pnpm exec vitest run --testTimeout 600000)

"$tools/llvm-profdata" merge -sparse "$profiles"/*.profraw -o "$profiles/all.profdata"
report=$("$tools/llvm-cov" report "$engine" -instr-profile="$profiles/all.profdata" \
  --ignore-filename-regex='/\.cargo/|/rustc/')
echo "$report"

# The last line is the whole: regions, functions and lines, each with the share run.
read -r regions functions lines < <(echo "$report" | awk '/^TOTAL/ { gsub("%", ""); print $4, $7, $10 }')
failed=0
for each in "regions $regions $REGIONS" "functions $functions $FUNCTIONS" "lines $lines $LINES"; do
  set -- $each
  if awk -v had="$2" -v least="$3" 'BEGIN { exit !(had < least) }'; then
    echo "$1: $2% of the engine is run, and the least is $3%" >&2
    failed=1
  fi
done
exit $failed
