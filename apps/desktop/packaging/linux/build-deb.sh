#!/usr/bin/env bash
# Puts the desktop app and the receiver it starts into one .deb.
#
#   bun install && bun run --cwd apps/desktop build
#   core/without-paths.sh cargo build --release -p contrail-desktop -p contrail-receiver
#   apps/desktop/packaging/linux/build-deb.sh [folder for the package]
#
# Nothing in it comes from elsewhere: GStreamer and its plugins are the system's own.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
out=$(realpath -m "${1:-$root/dist}")
built=${CARGO_TARGET_DIR:-$root/target}/release
version=$(sed -n 's/^version = "\(.*\)"/\1/p' "$root/Cargo.toml" | head -1)
architecture=$(dpkg --print-architecture)
id=sh.contrail.Desktop

"$root/core/without-paths.sh" --check "$built/contrail" "$built/contrail-receiver"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
chmod 755 "$work"
put() { install -D -m "${3:-644}" "$1" "$work/package/$2"; }

put "$built/contrail" usr/bin/contrail 755
put "$built/contrail-receiver" usr/bin/contrail-receiver 755
put "$here/$id.desktop" "usr/share/applications/$id.desktop"
put "$here/$id.metainfo.xml" "usr/share/metainfo/$id.metainfo.xml"

icons=$root/apps/desktop/icons
put "$icons/32x32.png" "usr/share/icons/hicolor/32x32/apps/$id.png"
put "$icons/128x128.png" "usr/share/icons/hicolor/128x128/apps/$id.png"
put "$icons/128x128@2x.png" "usr/share/icons/hicolor/256x256/apps/$id.png"
put "$icons/icon.png" "usr/share/icons/hicolor/512x512/apps/$id.png"
put "$root/design/icons/contrail-icon.svg" "usr/share/icons/hicolor/scalable/apps/$id.svg"
put "$root/design/icons/contrail-mark.svg" "usr/share/icons/hicolor/symbolic/apps/$id-symbolic.svg"

put "$here/dolphin.desktop" usr/share/kio/servicemenus/send-to-contrail.desktop
put "$here/nemo.nemo_action" usr/share/nemo/actions/send-to-contrail.nemo_action
put "$here/thunar.desktop" usr/share/Thunar/sendto/send-to-contrail.desktop
put "$here/nautilus.py" usr/share/nautilus-python/extensions/send-to-contrail.py
put "$root/apps/receiver-linux/packaging/apparmor/contrail-receiver" etc/apparmor.d/contrail-receiver

target=$(rustc -vV | sed -n 's/^host: //p')
{
  cat "$root/LICENSE"
  printf '\nThe typefaces Mona Sans and Mona Sans Mono:\n\n'
  cat "$root/design/fonts/LICENSE-Mona-Sans.txt"
  printf '\n'
  (cd "$root" && core/notices.sh contrail-desktop "$target" && core/notices.sh contrail-receiver "$target")
} > "$work/copyright"
put "$work/copyright" usr/share/doc/contrail/copyright

# The libraries that the two programs are linked with, and in which versions.
mkdir "$work/debian"
printf 'Source: contrail\n\nPackage: contrail\nArchitecture: any\nDepends: ${shlibs:Depends}\n' > "$work/debian/control"
libraries=$(cd "$work" && dpkg-shlibdeps -O package/usr/bin/contrail package/usr/bin/contrail-receiver 2>/dev/null | sed -n 's/^shlibs:Depends=//p')
plugins=$(paste -sd, "$here/run-packages.txt" | sed 's/,/, /g')

mkdir "$work/package/DEBIAN"
cat > "$work/package/DEBIAN/control" <<CONTROL
Package: contrail
Version: $version
Architecture: $architecture
Maintainer: Caelen Cater <caelen-cater@users.noreply.github.com>
Section: video
Priority: optional
Homepage: https://contrail.sh
Installed-Size: $(du -sk "$work/package/usr" | cut -f1)
Depends: $libraries, $plugins, xdg-desktop-portal
Recommends: python3-nautilus
Conflicts: contrail-receiver
Provides: contrail-receiver
Description: Put a screen, a video or a file on any display
 The display shows a code. Type it, press one button, and your screen is there:
 on the same network or over the internet, without an account. This computer can
 be such a display as well.
CONTROL
echo /etc/apparmor.d/contrail-receiver > "$work/package/DEBIAN/conffiles"
cat > "$work/package/DEBIAN/postinst" <<'SCRIPT'
#!/bin/sh
set -e
# Only needed on systems that switch AppArmor on, and those load it at the next start too.
if [ "$1" = configure ] && command -v apparmor_parser > /dev/null && [ -d /sys/kernel/security/apparmor ]; then
  apparmor_parser -r /etc/apparmor.d/contrail-receiver || true
fi
SCRIPT
chmod 755 "$work/package/DEBIAN/postinst"

mkdir -p "$out"
package=$out/contrail_${version}_$architecture.deb
dpkg-deb --root-owner-group -Zxz --build "$work/package" "$package" > /dev/null
echo "$package"
