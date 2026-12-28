#!/usr/bin/env bash
# Builds the Flatpak and puts it into one file. Needs flatpak-builder, and fetches the
# runtime from Flathub.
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
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
cd "$work"
flatpak-builder --user --install-deps-from=flathub --force-clean --disable-rofiles-fuse \
  --state-dir="$work/state" --repo="$work/repo" "$work/build" "$here/$id.yml" || {
  # The builder says that the description of the app is wrong, and not what about it.
  flatpak run --filesystem="$work" --command=appstreamcli org.gnome.Sdk//51 \
    compose --print-report=full --prefix=/ --origin="$id" --result-root="$work/report" "$work/build/files" || true
  exit 1
}
flatpak build-bundle "$work/repo" "$out/Contrail-$version-$(uname -m).flatpak" "$id" \
  --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo
