#!/usr/bin/env bash
# Fails when a source folder holds more than MAX_FOLDER_FILES tracked files: past that, group the
# files into feature folders.
set -euo pipefail

MAX_FOLDER_FILES=15

crowded="$(git ls-files -- 'apps/*' 'cli/*' 'packages/*' 'e2e/*' ':!:**/fixtures/**' ':!:**/public/**' \
  | xargs -n1 dirname | sort | uniq -c | awk -v max="$MAX_FOLDER_FILES" '$1 > max')"
if [ -n "$crowded" ]; then
  echo "folders over $MAX_FOLDER_FILES files; group them into feature folders:" >&2
  echo "$crowded" >&2
  exit 1
fi
