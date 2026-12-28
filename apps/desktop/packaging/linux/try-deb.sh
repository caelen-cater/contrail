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
