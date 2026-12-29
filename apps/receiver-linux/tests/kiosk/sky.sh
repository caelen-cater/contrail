#!/bin/bash
# The sky home screen as a Raspberry Pi has it: finished pictures in WPE WebKit, on a compositor without a graphics
# card. Takes a picture of some skies and of the board, and says how much memory the page took for each.
#
#   apps/receiver-linux/tests/kiosk/sky.sh <folder for the pictures>
set -euo pipefail
mkdir -p "$1"
pictures=$(realpath "$1")
cd "$(dirname "$0")/../../../.."
image=contrail-kiosk-check port=${PORT:-18273}
docker build -q -t "$image" apps/receiver-linux/tests/kiosk

python3 -m http.server -b 127.0.0.1 "$port" -d apps/receiver-linux/ui >/dev/null 2>&1 &
server=$!
trap 'kill $server' EXIT

cat > "$pictures/look.sh" <<'INSIDE'
export COG_PLATFORM_WL_VIEW_FULLSCREEN=1 COG_PLATFORM_WL_VIEW_WIDTH=1280 COG_PLATFORM_WL_VIEW_HEIGHT=720
show() {
  cog --platform=wl --bg-color=black -- "http://127.0.0.1:$PORT/preview.html?tools=0&$2" >/dev/null 2>&1 &
  sleep 20
  grim "/pictures/$1.png"
  for page in $(pgrep WPEWebProcess); do awk -v name="$1" '/^Pss:/ { sum += $2 } END { printf "%s: the page takes %d MB\n", name, sum / 1024 }' "/proc/$page/smaps_rollup"; done >> /pictures/memory.txt
  before=$(awk '{ print $14 + $15 }' "/proc/$(pgrep WPEWebProcess | tail -1)/stat"); sleep 10
  after=$(awk '{ print $14 + $15 }' "/proc/$(pgrep WPEWebProcess | tail -1)/stat"); echo "$1: and $((after - before)) hundredths of a second of a core in ten seconds" >> /pictures/memory.txt
  kill %1; wait %1 2>/dev/null
}
show board 'screen=board'
show day 'screen=sky&pictures=1&hour=15&weather=partly'
show evening 'screen=sky&pictures=1&hour=18.6&weather=partly&card=wide'
show night 'screen=sky&pictures=1&hour=22&weather=clear'
show above 'screen=sky&pictures=1&hour=17&weather=partly&view=above'
INSIDE
rm -f "$pictures/memory.txt"
docker run --rm --init --network host --cap-add SYS_ADMIN --cap-add NET_ADMIN \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined \
  -v "$pictures:/pictures" -v "$PWD/apps/receiver-linux/packaging/labwc:/labwc:ro" -e PORT="$port" \
  -e WLR_BACKENDS=headless -e WLR_RENDERER=pixman -e WLR_LIBINPUT_NO_DEVICES=1 -e XDG_RUNTIME_DIR=/tmp -e HOME=/tmp \
  "$image" dbus-run-session labwc -C /labwc -S 'bash /pictures/look.sh'
rm "$pictures/look.sh"
cat "$pictures/memory.txt"
[ "$(find "$pictures" -name '*.png' -size +20k | wc -l)" -ge 5 ]
