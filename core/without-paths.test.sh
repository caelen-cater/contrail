#!/bin/sh
# What core/without-paths.sh --check lets through, and what not.
set -eu

check=$(cd "$(dirname "$0")" && pwd)/without-paths.sh
folder=$(mktemp -d)
trap 'rm -r "$folder"' EXIT
export HOME="$folder/home/ana" CARGO_HOME="$folder/cargo" CARGO_TARGET_DIR="$folder/elsewhere/target"
printf 'nothing to see' >"$folder/clean"

passes() { "$check" --check "$@" || { echo "refused, and should not have been: $*" >&2; exit 1; }; }
refuses() {
  if "$check" --check "$@" 2>/dev/null; then
    echo "let through: $*" >&2
    exit 1
  fi
}

passes "$folder/clean"
refuses "$folder/not-there"
refuses "$folder/clean" "$folder/not-there"
refuses
for path in "$HOME" "$CARGO_HOME" "$CARGO_TARGET_DIR"; do
  printf 'panicked at %s/src/main.rs' "$path" >"$folder/told"
  refuses "$folder/told"
done
echo "without-paths.sh looks at what it is given"
