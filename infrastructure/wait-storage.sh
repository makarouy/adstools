#!/usr/bin/env bash
# Wait until the one-shot storage-init container has finished creating the
# media bucket. Exits 0 on success, 1 if it failed or didn't finish in time.
# Usage: infrastructure/wait-storage.sh docker compose -f a.yml -f b.yml
set -u
for _ in $(seq 1 150); do
  state="$("$@" --profile storage ps -a --format '{{.State}} {{.ExitCode}}' storage-init 2>/dev/null | head -1)"
  case "$state" in
    "exited 0") echo "media storage ready"; exit 0 ;;
    exited*) echo "storage-init failed ($state)"; "$@" --profile storage logs --no-color storage-init storage | tail -40; exit 1 ;;
  esac
  sleep 2
done
echo "storage-init did not finish within 5 minutes"
exit 1
