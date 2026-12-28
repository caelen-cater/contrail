#!/bin/sh
# Starts an Android emulator on a runner, and waits until it can be used:
#   .github/android-emulator.sh <name> <device> <system image> <what draws> [<port>] [more options for the emulator]
# The log is <name>.log. A second emulator needs another port than 5554.
set -eu
name=$1 device=$2 image=$3 gpu=$4 port=${5:-5554}
shift 4
[ $# -eq 0 ] || shift
export ANDROID_SERIAL=emulator-$port
"$(dirname "$0")/android-sdk.sh" platform-tools emulator "$image"
# The two tools do not agree by themselves where a device is kept.
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n "$name" -k "$image" -d "$device"
[ -z "${GITHUB_PATH:-}" ] || echo "$ANDROID_HOME/platform-tools" >> "$GITHUB_PATH"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
if [ -e /dev/kvm ] && [ ! -w /dev/kvm ]; then
  echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules > /dev/null
  sudo udevadm control --reload-rules
  sudo udevadm trigger --name-match=kvm
  sleep 1
fi
if [ -n "${EMULATOR_POSTER:-}" ]; then
  # A picture that hangs in front of the camera, in the room that `-camera-back virtualscene` stands in.
  resources=$ANDROID_HOME/emulator/resources
  cp "$EMULATOR_POSTER" "$resources/contrail.png"
  printf 'poster contrail\nsize 1 1\nposition 0 0 -1.8\nrotation 0 0 0\ndefault contrail.png\n' >> "$resources/Toren1BD.posters"
fi
# Makes the key of this computer, which the device is given when it starts and not later.
adb start-server
nohup "$ANDROID_HOME/emulator/emulator" -avd "$name" -port "$port" -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics -gpu "$gpu" -memory "${EMULATOR_MEMORY:-3072}" -cores "${EMULATOR_CORES:-4}" "$@" > "$name.log" 2>&1 &
emulator=$!
up=
for i in $(seq 120); do
  up=$(timeout 10 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)
  [ "$up" = 1 ] && break
  kill -0 $emulator || break
  [ $((i % 10)) = 0 ] && { echo "after $((i * 4)) seconds: $(adb devices | tail -n +2 | tr '\n' ' ')"; tail -n 3 "$name.log"; }
  sleep 4
done
[ "$up" = 1 ] || { cat "$name.log"; exit 1; }
# Right after it has started, apps of the system answer late, and a window that says so would lie over ours for ever.
adb shell settings put global hide_error_dialogs 1
sleep 10
# A tablet of the same shape with fewer pixels. The processor draws all of them here, and the part of Android that asks
# before a screen is filmed hung for so long on the usual ones that the system ended it.
[ -z "${EMULATOR_SIZE:-}" ] || adb shell "wm size $EMULATOR_SIZE; wm density $EMULATOR_DENSITY"
# It goes on starting things for a while. A test in the middle of that would find a system that does not answer.
for i in $(seq 25); do
  load=$(timeout 10 adb shell cut -d. -f1 /proc/loadavg 2>/dev/null | tr -d '\r' || true)
  [ "${load:-9}" -lt 3 ] && break
  sleep 4
done
echo "it has settled down after $((i * 4)) seconds, to a load of ${load:-?}"
adb shell 'settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put secure immersive_mode_confirmations confirmed; settings put system screen_off_timeout 1800000'
adb shell 'getprop ro.build.fingerprint; wm size; wm density; pm list packages | grep -c com.google.android.gms' || true
