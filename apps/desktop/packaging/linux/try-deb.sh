#!/usr/bin/env bash
# Installs the package on a system that has nothing of ours, with what it says it needs and
# no more, and starts both programs. For a container: docker run ... ubuntu:24.04 bash /try-deb.sh
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y --no-install-recommends /dist/*.deb > /tmp/install.log 2>&1 || { tail -40 /tmp/install.log; exit 1; }
if dpkg -l | grep -E '^ii +(gstreamer1.0-plugins-ugly|libx264)' ; then
  # libav brings the library along. The plugin that would use it is not ours to ask for.
  dpkg -l gstreamer1.0-plugins-ugly 2> /dev/null | grep -q '^ii' && { echo 'the package pulls in the GPL plugins'; exit 1; }
fi
contrail --version
contrail-receiver --version

apt-get install -y --no-install-recommends xvfb dbus xdotool imagemagick > /dev/null
export HOME=/root LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
Xvfb :9 -screen 0 1280x800x24 -nolisten tcp &
export DISPLAY=:9
sleep 1
dbus-run-session -- bash -c '
  set -e
  contrail 2> /seen/contrail.log & app=$!
  for _ in $(seq 1 60); do xdotool search --onlyvisible --name "^Contrail$" > /dev/null 2>&1 && break; sleep 0.5; done
  sleep 3
  import -window root /seen/contrail.png
  kill -0 $app
  contrail --display
  for _ in $(seq 1 60); do [ -s "$HOME/.local/state/contrail/api-key" ] && break; sleep 0.5; done
  sleep 6
  import -window root /seen/display.png
  contrail-receiver status | tee /seen/status.txt
  [ -s /seen/status.txt ] || { cat /seen/contrail.log; echo "the display is not there"; exit 1; }
  contrail --quit
  wait $app
'

# The entry in the file manager. python3-nautilus comes with the package unless somebody says
# no, and Ubuntu has the rest.
dpkg-deb --field /dist/*.deb Recommends | grep -qw python3-nautilus
apt-get install -y --no-install-recommends nautilus python3-nautilus ffmpeg > /dev/null
mkdir -p /films ~/.local/share/nautilus-python/extensions
ffmpeg -loglevel error -f lavfi -i testsrc=duration=3 -pix_fmt yuv420p /films/harbour.mp4
# Asks our entry what it has for the file that Nautilus gives it, and presses it. This lies next
# to ours, is read by Nautilus as ours is, and gets the same files.
cat > ~/.local/share/nautilus-python/extensions/try.py <<'PYTHON'
import sys

from gi.repository import GObject, Nautilus


class Try(GObject.GObject, Nautilus.MenuProvider):
    pressed = False

    def get_file_items(self, *arguments):
        items = sys.modules["send-to-contrail"].SendToContrail().get_file_items(*arguments)
        with open("/seen/nautilus.txt", "a") as seen:
            for item in items:
                print(arguments[-1][0].get_name(), item.get_property("label"), file=seen)
        if items and not Try.pressed:
            Try.pressed = True
            items[0].emit("activate")
        return []
PYTHON
rm -f /seen/nautilus.txt
dbus-run-session -- bash -c '
  set -e
  RUST_LOG=info,contrail_sender=debug contrail 2> /seen/from-nautilus.log & app=$!
  for _ in $(seq 1 60); do xdotool search --onlyvisible --name "^Contrail$" > /dev/null 2>&1 && break; sleep 0.5; done
  GSK_RENDERER=cairo nautilus --select /films/harbour.mp4 2> /seen/nautilus.log & files=$!
  for _ in $(seq 1 60); do xdotool search --onlyvisible --class nautilus > /dev/null 2>&1 && break; sleep 0.5; done
  sleep 4
  xdotool search --onlyvisible --class nautilus windowfocus --sync key shift+F10
  for _ in $(seq 1 20); do [ -s /seen/nautilus.txt ] && break; sleep 0.5; done
  sleep 2
  import -window root /seen/nautilus.png
  cat /seen/nautilus.txt || { cat /seen/nautilus.log; exit 1; }
  grep -q "^harbour.mp4 Send to Contrail$" /seen/nautilus.txt
  grep -q "/films/harbour.mp4" /seen/from-nautilus.log || { cat /seen/from-nautilus.log; echo "the file did not get to the app"; exit 1; }
  kill $files
  contrail --quit
  wait $app
'
