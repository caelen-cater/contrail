#!/usr/bin/env bash
# Builds the Flatpak and puts it into one file. Needs flatpak-builder and appstream-compose,
# and fetches the runtime from Flathub.
#
#   apps/desktop/packaging/flatpak/build.sh [folder for the package]
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
out=$(realpath -m "${1:-$root/dist}")
version=$(sed -n 's/^version = "\(.*\)"/\1/p' "$root/Cargo.toml" | head -1)
id=sh.contrail.Desktop
work=${WORK:-$root/target/flatpak}
mkdir -p "$out" "$work"

# The builder describes the app for shops with the tools of the runtime. Those read a picture
# in a sandbox of its own, which they may not make from inside the builder on Ubuntu 24.04. So
# it leaves that out here, and the tools of this computer do it.
manifest=$here/$id.local.yml
trap 'rm -f "$manifest"' EXIT
{ cat "$here/$id.yml"; echo 'appstream-compose: false'; } > "$manifest"

flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
cd "$work"
build() { flatpak-builder --user --disable-rofiles-fuse --state-dir="$work/state" "$@" "$work/build" "$manifest"; }
build --install-deps-from=flathub --force-clean --build-only
about=$work/build/files/share/app-info
appstreamcli compose --print-report=full --prefix=/ --origin=flatpak --components="$id" --result-root="$work/build/files" \
  --data-dir="$about/xmls" --icons-dir="$about/icons/flatpak" "$work/build/files"
build --finish-only --repo="$work/repo"
flatpak build-bundle "$work/repo" "$out/Contrail-$version-$(uname -m).flatpak" "$id" \
  --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo
