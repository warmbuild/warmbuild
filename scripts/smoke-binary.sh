#!/usr/bin/env bash
set -euo pipefail

binary="${1:?usage: scripts/smoke-binary.sh <binary>}"
# The server answers within a second on a laptop; CI runners can be slower.
start_timeout_seconds=30

work="$(mktemp -d)"
supervisor=""
stop_supervisor() {
  if [ -n "$supervisor" ]; then
    kill "$supervisor" 2> /dev/null || true
    wait "$supervisor" 2> /dev/null || true
  fi
  rm -rf "$work"
}
trap stop_supervisor EXIT

"$binary" --version
"$binary" supervise --socket "$work/cache.sock" --dir "$work/store" --url http://127.0.0.1:9 \
  --pid "$work/supervisor.pid" > "$work/server.log" 2>&1 &
supervisor=$!

deadline=$((SECONDS + start_timeout_seconds))
until "$binary" selftest --socket "$work/cache.sock" > /dev/null 2>&1; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "smoke-binary: the cache server did not answer within ${start_timeout_seconds}s" >&2
    cat "$work/server.log" >&2
    exit 1
  fi
  sleep 0.5
done
echo "smoke-binary: $binary serves the cache"
