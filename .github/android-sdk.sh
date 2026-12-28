#!/bin/sh
# Installs parts of the Android SDK on a runner, and accepts their licences.
set -eu
manager=$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager
yes | "$manager" --licenses > /dev/null || true
"$manager" "$@" > /dev/null
