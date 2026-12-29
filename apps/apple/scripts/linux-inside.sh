#!/bin/sh
# Puts a Linux inside of this Mac, with the receiver for Linux on it as a display that shows nothing and writes down what it
# decoded. It has a kernel and a network of its own, and its clock is set by the Mac's.
#
#   linux-inside.sh <contrail-receiver> <port of the site here> <port of the films here>
#
# With SOUND=1 it writes down the sound as well. Then films do not keep time, so that is for mirrors only.
#
# It prints the address and the key of the display (scripts/puppet.ts). Lima (https://lima-vm.io) has to be there, and the program
# has to be one for the same processor.
set -eu
receiver=$1 site=$2 films=$3
name=contrail port=27990
root=$(cd "$(dirname "$0")/../../.." && pwd)
if ! limactl list --quiet 2>/dev/null | grep -qx $name; then
  # Whatever listens in there can be reached here too. The site and the films must not be, or they would lead to themselves.
  limactl start --name=$name --tty=false --vm-type=vz --cpus=2 --memory=3 --disk=20 --mount-none --containerd=none \
    --set ".portForwards = [{\"guestPort\": $site, \"ignore\": true}, {\"guestPort\": $films, \"ignore\": true}]" template:ubuntu-24.04 >&2
fi
inside() { limactl shell --workdir / $name "$@"; }
if ! inside test -x /tmp/contrail-receiver; then
  inside sudo sh -c "apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends \
    libgtk-4-1 libwebkitgtk-6.0-4 $(tr '\n' ' ' < "$root/apps/receiver-linux/packaging/run-packages.txt")" > /dev/null
  limactl copy "$receiver" $name:/tmp/contrail-receiver
  inside chmod +x /tmp/contrail-receiver
  printf 'name = "Linux"\nrelay = "http://localhost:%s"\nport = %s\n' "$site" $port > "${TMPDIR:-/tmp}/contrail-linux.toml"
  limactl copy "${TMPDIR:-/tmp}/contrail-linux.toml" $name:/tmp/receiver.toml
  # The site and the films are on the Mac, and there they are where they are here.
  ssh -F "$(limactl list --format '{{.Dir}}' $name)/ssh.config" -o ControlMaster=no -o ControlPath=none -f -N \
    -R "$site:127.0.0.1:$site" -R "$films:127.0.0.1:$films" lima-$name > /dev/null 2>&1
fi
inside sh -c "[ ! -s /tmp/pid ] || { kill \$(cat /tmp/pid); sleep 2; }; rm -rf /tmp/state /tmp/frames /tmp/sound
  CONTRAIL_FRAMES_TO=/tmp/frames ${SOUND:+CONTRAIL_SOUND_TO=/tmp/sound} RUST_LOG=info,contrail_receiver=debug,contrail_display=debug,contrail_media=debug \
  setsid nohup /tmp/contrail-receiver --display headless --config /tmp/receiver.toml --state /tmp/state > /tmp/receiver.log 2>&1 < /dev/null & echo \$! > /tmp/pid
  for i in \$(seq 60); do [ -s /tmp/state/api-key ] && break; sleep 1; done; cat /tmp/state/api-key" > "${TMPDIR:-/tmp}/contrail-key"
key=$(cat "${TMPDIR:-/tmp}/contrail-key")
for i in $(seq 40); do
  curl -s -m 3 -H "authorization: Bearer $key" "http://127.0.0.1:$port/v1/status" | grep -q '"online": *true' && { echo "http://127.0.0.1:$port#$key"; exit 0; }
  sleep 1
done
echo 'The display does not get to the site:' >&2
inside tail -20 /tmp/receiver.log >&2
exit 1
