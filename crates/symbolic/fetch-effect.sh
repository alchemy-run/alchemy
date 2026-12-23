#!/usr/bin/env bash
# Fetches the `effect` the ports are written from, and says where its code is.
#
# The engine carries effect's own code, which this repository does not keep: `build.rs`
# takes it from the package. Where the repository's packages are installed that is the one
# in `node_modules`. A machine that only builds the engine has none, and gets it with this:
#
#   EFFECT_DIST="$(crates/symbolic/fetch-effect.sh "$RUNNER_TEMP/effect")" cargo build
#
# `ports/effect.lock` names the version, and the print the registry gives of its package:
# one that does not come to that print is not unpacked.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
version="$(sed -n 1p "$here/ports/effect.lock")"
integrity="$(sed -n 2p "$here/ports/effect.lock")"
to="${1:?where to put it}"
mkdir -p "$to"
curl -fsSL --retry 3 "https://registry.npmjs.org/effect/-/effect-$version.tgz" -o "$to/effect.tgz"
found="sha512-$(openssl dgst -sha512 -binary "$to/effect.tgz" | openssl base64 -A)"
if [ "$found" != "$integrity" ]; then
  echo "effect $version from the registry is not the package the ports were written from" >&2
  exit 1
fi
# From inside it: a path with a drive's letter reads as another machine to tar.
(cd "$to" && tar -xzf effect.tgz)
echo "$to/package/dist"
