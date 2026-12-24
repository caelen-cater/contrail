#!/bin/bash
# Installs the Contrail receiver as a kiosk on Raspberry Pi OS Lite or Debian 13.
# Run it again to update. See README.md.
set -euo pipefail

usage() {
  cat <<'TEXT'
sudo ./install.sh [options]

  --name <name>     what people see when they pick this display
  --relay <host>    the relay to use, such as 192.168.1.5:8443 or relay.example.org.
                    "" for none: then only apps on the same network can share
  --home <url>      a page of your own as the home screen
  --binary <file>   the program, when it is not next to this script
  --no-cec          leave the television's remote alone
  --remove          take everything off again, settings included
TEXT
}

here=$(cd "$(dirname "$0")" && pwd)
binary=$here/contrail-receiver cec=yes remove=no settings=()
while [ $# -gt 0 ]; do
  case $1 in
    --name) settings+=(name "${2:?--name needs a name}"); shift 2 ;;
    --relay) settings+=(relay "${2?--relay needs a host, or \"\" for none}"); shift 2 ;;
    --home) settings+=(home.url "${2?--home needs an address, or \"\" for our own screen}"); shift 2 ;;
    --binary) binary=${2:?--binary needs a file}; shift 2 ;;
    --no-cec) cec=no; shift ;;
    --remove) remove=yes; shift ;;
    -h | --help) usage; exit ;;
    *) echo "unknown option $1" >&2; usage >&2; exit 2 ;;
  esac
done
if [ "$(id -u)" -ne 0 ]; then
  echo 'This changes the system, so run it with sudo.' >&2
  exit 1
fi

if [ "$remove" = yes ]; then
  systemctl disable --now contrail-kiosk.service 2>/dev/null || true
  systemctl stop 'contrail-cec@*.service' 2>/dev/null || true
  rm -rf /etc/contrail /usr/lib/contrail /usr/share/contrail /usr/bin/contrail-receiver
  rm -f /etc/pam.d/contrail /etc/udev/rules.d/70-contrail-cec.rules
  rm -f /etc/systemd/system/contrail-kiosk.service /etc/systemd/system/contrail-cec@.service
  systemctl daemon-reload
  udevadm control --reload
  if id contrail >/dev/null 2>&1; then
    systemctl stop "user@$(id -u contrail).service" 2>/dev/null || true
    deluser --quiet contrail
  fi
  rm -rf /var/lib/contrail
  echo 'Contrail is gone. The packages it used are still there: labwc, cog and GStreamer.'
  exit
fi

. /etc/os-release
if [ "${VERSION_ID%%.*}" -lt 13 ] 2>/dev/null; then
  echo "This needs Debian 13 or Raspberry Pi OS based on it (trixie). This is $PRETTY_NAME." >&2
  exit 1
fi
if [ ! -x "$binary" ]; then
  echo "There is no program at $binary. Use --binary, or build it: see README.md." >&2
  exit 1
fi

packages=(
  labwc cog dbus-user-session libpam-systemd
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
  gstreamer1.0-libav gstreamer1.0-nice gstreamer1.0-alsa
  fonts-noto-core ca-certificates
)
[ "$cec" = yes ] && packages+=(v4l-utils ir-keytable)
apt-get update
apt-get install -y --no-install-recommends "${packages[@]}"

if ! "$binary" --version >/dev/null; then
  echo "The program does not run here. Is it the one for $(dpkg --print-architecture)?" >&2
  exit 1
fi

if ! id contrail >/dev/null 2>&1; then
  adduser --system --group --home /var/lib/contrail --shell /usr/sbin/nologin contrail
fi
for group in video render audio; do
  if getent group "$group" >/dev/null && [[ " $(id -nG contrail) " != *" $group "* ]]; then
    adduser --quiet contrail "$group"
  fi
done

install -D -m 755 "$binary" /usr/bin/contrail-receiver.new
mv /usr/bin/contrail-receiver.new /usr/bin/contrail-receiver
install -d /etc/contrail/labwc /usr/lib/contrail /usr/share/contrail/icons
for file in rc.xml environment; do
  # Someone may have set a resolution or a keyboard there.
  [ -e "/etc/contrail/labwc/$file" ] || install -m 644 "$here/labwc/$file" /etc/contrail/labwc/
done
cp -R "$here/cursor/contrail-blank" /usr/share/contrail/icons/
install -m 644 "$here/pam/contrail" /etc/pam.d/contrail
install -m 644 "$here/systemd/contrail-kiosk.service" /etc/systemd/system/
if [ "$cec" = yes ]; then
  install -m 755 "$here/cec/cec-setup" /usr/lib/contrail/
  install -m 644 "$here/systemd/contrail-cec@.service" /etc/systemd/system/
  install -m 644 "$here/cec/70-contrail-cec.rules" /etc/udev/rules.d/
  udevadm control --reload
  udevadm trigger --action=add --subsystem-match=cec
fi

for ((at = 0; at < ${#settings[@]}; at += 2)); do
  runuser -u contrail -- env HOME=/var/lib/contrail \
    /usr/bin/contrail-receiver set "${settings[at]}" "${settings[at + 1]}" >/dev/null
done

systemctl daemon-reload
systemctl enable contrail-kiosk.service
systemctl restart contrail-kiosk.service

echo
echo "Contrail is on. Settings: http://$(hostname):27272"
echo 'Its key: sudo -Hu contrail contrail-receiver key'
