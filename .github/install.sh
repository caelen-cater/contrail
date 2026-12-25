#!/usr/bin/env bash
# Installs Ubuntu packages and leaves what it downloaded in ~/debs, for the workflow to cache.
# GitHub's mirror is sometimes so slow that the display's packages take forty minutes.
set -euo pipefail

debs="$HOME/debs"
mkdir -p "$debs/partial"
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  -o "Dir::Cache::Archives=$debs" -o APT::Keep-Downloaded-Packages=true -o Acquire::Retries=3 "$@"
# These belong to root alone, and the cache could not read them.
sudo rm -rf "$debs/partial" "$debs/lock"
sudo chown -R "$(id -u):$(id -g)" "$debs"
