#!/usr/bin/env bash
set -Eeuo pipefail

# List original names before extraction. Both tar failures and rejected entries must fail the caller.
export LC_ALL=C
tar --list --absolute-names --quoting-style=escape --file "$1" | awk '
  /^\// || /\.\.\// || /(^|\/)\.\.$/ || /\\/ || seen[$0]++ { bad = 1 }
  END { if (bad || !NR) exit 1 }
' || { printf 'invalid runtime config archive or unsafe path\n' >&2; exit 1; }
tar --list --verbose --file "$1" | awk '$1 !~ /^[-d]/ { bad = 1 } END { exit bad }' \
  || { printf 'runtime config archive contains links or unsupported entries\n' >&2; exit 1; }
