#!/bin/sh
# Prints the licences of every crate that ends up in a program, with their texts.
# They have to go with every copy of it.
#
#   core/notices.sh <package> <target> [options of cargo tree, such as --features]
set -eu
package=$1
target=$2
shift 2

registry=${CARGO_HOME:-$HOME/.cargo}/registry/src
seen=$(mktemp -d)
trap 'rm -rf "$seen"' EXIT

echo "This program contains the following software."
cargo tree --locked -p "$package" --target "$target" -e normal,no-proc-macro --prefix none -f '{p}|{l}|{r}' "$@" |
  sed 's/ (\*)$//' | grep -v '^[^|]* (/' | sort -u |
  while IFS='|' read -r crate licence source; do
    name=${crate%% v*}
    version=${crate#* v}
    version=${version%% *}
    printf '\n================================================================\n%s %s\nLicence: %s\nSource: %s\n' \
      "$name" "$version" "$licence" "${source:-https://crates.io/crates/$name}"
    for file in "$registry"/*/"$name-$version"/*; do
      case $(basename "$file" | tr '[:upper:]' '[:lower:]') in
        licen[cs]e* | copying* | notice* | unlicense*) [ -f "$file" ] || continue ;;
        *) continue ;;
      esac
      sum=$(cksum < "$file" | tr ' ' -)
      if [ -e "$seen/$sum" ]; then
        printf '\n(%s: the same text as for %s)\n' "$(basename "$file")" "$(cat "$seen/$sum")"
      else
        echo "$name" > "$seen/$sum"
        printf '\n'
        cat "$file"
      fi
    done
  done
