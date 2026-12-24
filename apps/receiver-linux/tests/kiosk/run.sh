#!/bin/bash
# Runs the kiosk test in a container with Debian 13's labwc, cog and GStreamer.
# The test itself is built here, so this machine needs what building the receiver
# needs, and a C library that is not newer than Debian's.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
image=contrail-kiosk-check

docker build -t "$image" apps/receiver-linux/tests/kiosk
test=$(cargo test -p contrail-receiver --no-default-features --features kiosk --test kiosk --no-run --message-format=json \
  | sed -n 's/.*"executable":"\([^"]*\/kiosk-[^"]*\)".*/\1/p' | tail -1)

# The test keeps pictures of what it saw in the folder that CONTRAIL_KIOSK_TEST_PICTURES names.
pictures=()
if [ -n "${CONTRAIL_KIOSK_TEST_PICTURES:-}" ]; then
  mkdir -p "$CONTRAIL_KIOSK_TEST_PICTURES"
  pictures=(-v "$(realpath "$CONTRAIL_KIOSK_TEST_PICTURES"):/pictures" -e CONTRAIL_KIOSK_TEST_PICTURES=/pictures)
fi

# WebKit puts its pages in a sandbox, which takes the right to make namespaces.
docker run --rm --init --cap-add SYS_ADMIN --cap-add NET_ADMIN \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined \
  -v "$PWD:$PWD:ro" -v "$test:/kiosk-test:ro" -w "$PWD/apps/receiver-linux" \
  ${pictures[@]+"${pictures[@]}"} \
  "$image" /kiosk-test --ignored --nocapture
