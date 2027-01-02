#!/usr/bin/env bash
# How much of the engine the Domain tests run, held to a least.
#
# Builds the engine so that it counts what it runs, runs the tests of `packages/domain` and of
# the bank example on that build, and fails where less of it was run than the numbers below.
# A change that adds code no test runs takes the numbers down, and is stopped here.
#
#   crates/symbolic/coverage.sh                 # all of it, here
#
# CI runs it in parts, each on its own machine, with the engine built once:
#
#   crates/symbolic/coverage.sh build           # the engine that counts
#   crates/symbolic/coverage.sh run domain 1/4  # a part of the Domain tests, counted
#   crates/symbolic/coverage.sh run bank        # the bank example's tests, counted
#   crates/symbolic/coverage.sh report DIR      # every part's counts in DIR, held to the least
#
# Each `run` leaves what it counted in `target/coverage/counted/<part>.profdata`.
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

# Where it was started: a directory it is given is from there.
started=$PWD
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

engine="$crates/target/coverage/release/symbolic"
counted="$crates/target/coverage/counted"

build() {
  RUSTFLAGS="-C instrument-coverage" CARGO_TARGET_DIR="$crates/target/coverage" \
    cargo build --release --locked
}

# One part of the tests, on the engine that counts: what it ran, merged into one file.
run() {
  local part=$1 shard=${2:-}
  local profiles
  profiles=$(mktemp -d)
  # Every run of the engine adds what it counted to one of a few files: a file for each would
  # be two megabytes for each of tens of thousands of runs.
  local into="$profiles/%8m.profraw"
  # The build that counts is slower, and a test that fails on it is a test that fails.
  # What it counts is one table that all its threads write to, and they wait on each other to:
  # with eight a search takes four times as long as with one.
  export RAYON_NUM_THREADS=1
  case "$part" in
    domain)
      (cd "$root/packages/domain" &&
        LLVM_PROFILE_FILE="$into" SYMBOLIC_BINARY="$engine" \
          pnpm exec vitest run --testTimeout 600000 ${shard:+--shard=$shard})
      ;;
    bank)
      # Its tests name their own time, which a slow machine can pass with every file at once:
      # one file at a time, each test has the whole machine.
      (cd "$root/examples/cloudflare-domain/packages/domain" &&
        LLVM_PROFILE_FILE="$into" SYMBOLIC_BINARY="$engine" \
          pnpm exec vitest run --testTimeout 600000 --no-file-parallelism)
      ;;
    *)
      echo "no part named $part: domain or bank" >&2
      exit 2
      ;;
  esac
  mkdir -p "$counted"
  local name=$part${shard:+-${shard%/*}}
  # A part none of whose tests start the engine counts nothing.
  if compgen -G "$profiles/*.profraw" > /dev/null; then
    "$tools/llvm-profdata" merge -sparse "$profiles"/*.profraw -o "$counted/$name.profdata"
  fi
  rm -rf "$profiles"
}

report() {
  local dir=$1
  case "$dir" in
    /*) ;;
    *) dir="$started/$dir" ;;
  esac
  "$tools/llvm-profdata" merge -sparse "$dir"/*.profdata -o "$dir/all.profdata.merged"
  local report
  report=$("$tools/llvm-cov" report "$engine" -instr-profile="$dir/all.profdata.merged" \
    --ignore-filename-regex='/\.cargo/|/rustc/')
  echo "$report"

  # The last line is the whole: regions, functions and lines, each with the share run.
  read -r regions functions lines < <(echo "$report" | awk '/^TOTAL/ { gsub("%", ""); print $4, $7, $10 }')
  local failed=0
  for each in "regions $regions $REGIONS" "functions $functions $FUNCTIONS" "lines $lines $LINES"; do
    set -- $each
    if awk -v had="$2" -v least="$3" 'BEGIN { exit !(had < least) }'; then
      echo "$1: $2% of the engine is run, and the least is $3%" >&2
      failed=1
    fi
  done
  return $failed
}

case "${1:-all}" in
  build) build ;;
  run) run "${2:?domain or bank}" "${3:-}" ;;
  report) report "${2:?the directory with what each part counted}" ;;
  all)
    build
    rm -rf "$counted"
    run domain
    run bank
    report "$counted"
    ;;
  *)
    echo "usage: coverage.sh [build | run domain [i/n] | run bank | report DIR]" >&2
    exit 2
    ;;
esac
