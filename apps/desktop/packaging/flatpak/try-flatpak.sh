#!/usr/bin/env bash
# Installs the package on a computer that has nothing of ours, opens the window and the home
# screen, and has one of them show something on the other.
#
#   try-flatpak.sh <package> <folder for pictures>
set -euo pipefail
package=$(realpath "$1") seen=$(realpath -m "$2")
id=sh.contrail.Desktop
mkdir -p "$seen"
flatpak install --user --noninteractive "$package"
flatpak info --user --show-permissions $id | tee "$seen/permissions.txt"
flatpak run $id --version
flatpak run --command=contrail-receiver $id --version
for part in openh264enc webrtcbin pipewiresrc pulsesrc playbin3 avdec_h264 avdec_aac; do
  flatpak run --command=gst-inspect-1.0 $id --exists $part || { echo "there is no $part in the sandbox"; exit 1; }
done

export LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 id seen
Xvfb :9 -screen 0 1280x800x24 -nolisten tcp &
trap 'kill %1' EXIT
export DISPLAY=:9
unset WAYLAND_DISPLAY
sleep 1
dbus-run-session -- bash -c '
  set -euo pipefail
  until_() { for _ in $(seq 1 90); do eval "$2" && { echo "ok    $1"; return; }; sleep 0.5; done; import -window root "$seen/failed.png"; echo "waited for: $1"; tail -n 50 "$seen"/*.log; exit 1; }
  flatpak run --env=RUST_LOG=info,display=debug $id 2> "$seen/contrail.log" & app=$!
  until_ "the window" "xdotool search --onlyvisible --name ^Contrail\$ > /dev/null 2>&1"
  sleep 4
  import -window root "$seen/window.png"

  # The home screen, started by the app.
  flatpak run $id --display
  state=$HOME/.var/app/$id/.local/state/contrail
  until_ "the key of the display" "[ -s $state/api-key ]"
  sleep 8
  import -window root "$seen/home-screen.png"
  until_ "the display" "flatpak run --command=contrail-receiver $id status > $seen/status.txt 2>&1"
  cat "$seen/status.txt"

  # A display of its own, without a window, and a drawn picture on it. No site is needed.
  tv=$HOME/.var/app/$id/data/tv
  mkdir -p "$tv"
  printf "name = \"TV\"\nrelay = \"localhost:9\"\nport = 27399\n[policy]\napproval = \"open\"\n" > "$tv/receiver.toml"
  flatpak run --command=contrail-receiver $id --display headless --config "$tv/receiver.toml" --state "$tv" 2> "$seen/tv.log" & display=$!
  ask() { curl -s -H "Authorization: Bearer $(cat "$tv/api-key")" http://127.0.0.1:27399/v1/status; }
  until_ "a link of the other display" "ask 2> /dev/null | jq -e .pairing.url > /dev/null"
  link=$(ask | jq -r .pairing.url)
  flatpak run $id --quit
  wait $app || true
  flatpak run --env=CONTRAIL_SHARE_PATTERN=1 --env=RUST_LOG=info $id --hidden "$link" --share screen 2> "$seen/sending.log" & app=$!
  until_ "a picture on the display" "ask | jq -e \".cast.state == \\\"playing\\\"\" > /dev/null"
  sed "s/\x1b\[[0-9;]*m//g" "$seen/sending.log" | grep -o "sharing encoder.*"
  flatpak run $id --quit
  wait $app || true
  kill $display
'
