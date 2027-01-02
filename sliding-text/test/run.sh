#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
# The host test compiles the actual app source, not an extracted lifecycle helper.
# CFLAGS may be set by callers to enable ASan/UBSan.
for platform in legacy emery gabbro; do
  define=
  case "$platform" in
    emery) define=-DPBL_PLATFORM_EMERY ;;
    gabbro) define=-DPBL_PLATFORM_GABBRO ;;
  esac
  "${CC:-cc}" -std=c11 -Wall -Wextra -Wno-unused-parameter -Wno-unused-variable -Wno-return-type ${CFLAGS:-} $define \
    -Itest test/animation_lifecycle.c src/num2words.c -o "$tmp/test-$platform"
  "$tmp/test-$platform"
done
