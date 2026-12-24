#!/bin/sh
# Starts coturn with the secret that the relay uses too, and never without one.
set -eu
umask 077

if [ -z "${TURN_URLS:-}" ]; then
  echo "TURN_URLS is not set, so the relay sends nobody here. Waiting without opening a port."
  exec tail -f /dev/null
fi

secret=${TURN_SECRET:-}
if [ -z "$secret" ] && [ -r /turn/secret ]; then
  secret=$(cat /turn/secret)
fi
if [ "${#secret}" -lt 32 ]; then
  echo "The TURN secret is missing or shorter than 32 characters. Set TURN_SECRET, or leave it out and let the relay make one." >&2
  exit 1
fi

# In a file, because every user of the machine can read the arguments of a program.
{
  cat /etc/contrail/turnserver.conf
  printf '\nstatic-auth-secret=%s\n' "$secret"
  if [ -n "${TURN_EXTERNAL_IP:-}" ]; then
    printf 'external-ip=%s\n' "$TURN_EXTERNAL_IP"
  fi
} > /tmp/turnserver.conf

exec turnserver -c /tmp/turnserver.conf
