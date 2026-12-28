#!/bin/sh
# Builds what is handed to other people without the paths of this machine in it. Rust writes
# the path of every source into the program, for its messages: that would tell who built it,
# and make another file of the same source on another machine.
#
#   core/without-paths.sh cargo build --release ...
#   core/without-paths.sh --check <file>...     fails when one of them has such a path in it
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cargo=${CARGO_HOME:-$HOME/.cargo}
target=${CARGO_TARGET_DIR:-$root/target}
# In Git's shell on Windows. The compiler knows only the names of Windows.
if command -v cygpath >/dev/null; then
  native() { cygpath -w "$1"; }
else
  native() { printf '%s' "$1"; }
fi

if [ "${1:-}" = --check ]; then
  shift
  found=0
  for file in "$@"; do
    for path in "$HOME" "$cargo" "$root"; do
      # A container may have / for a home and /src for the source. They tell nothing about
      # anybody, and they are in every file, as in /cargo/registry/src.
      case "$path" in
        /*/*) ;;
        *) continue ;;
      esac
      if LC_ALL=C grep -aqF -e "$path/" -e "$(native "$path")" "$file"; then
        echo "$file has $path in it. Build it with core/without-paths.sh." >&2
        found=1
        break
      fi
    done
  done
  exit $found
fi

[ $# -gt 0 ] || { sed -n '6,7s/^# \{0,1\}//p' "$0" >&2; exit 2; }
# The last one that fits counts. Between two flags goes this character, because a path may
# have a space in it.
next=$(printf '\037')
flags=$(printf '%s' "${CARGO_ENCODED_RUSTFLAGS:-${RUSTFLAGS:-}}" | tr ' ' "$next")
for pair in "$(native "$HOME")=/home" "$(native "$target")=/target" "$(native "$root")=/contrail" "$(native "$cargo")=/cargo"; do
  flags="$flags${flags:+$next}--remap-path-prefix=$pair"
done
CARGO_ENCODED_RUSTFLAGS=$flags exec "$@"
