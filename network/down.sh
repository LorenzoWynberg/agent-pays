#!/usr/bin/env bash
# Tear the network down, including volumes and everything up.sh generated.
set -euo pipefail
cd "$(dirname "$0")"
docker compose down --volumes --remove-orphans --rmi local
rm -f .env.local
find creds -mindepth 1 ! -name .gitkeep -delete
