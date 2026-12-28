#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Only the verification identity reads objects. Never use the upload identity as a fallback.
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
remote="${BACKUP_VERIFY_REMOTE:?read-only verification remote required}"
base="${1:?expected daily or monthly set}"
[[ "$base" =~ ^(daily|monthly)/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z$ ]] || exit 2
workdir="$(mktemp -d "${BACKUP_TMPDIR:-/run/goofish-backup}/verify.XXXXXX")"
trap 'rm -rf "$workdir"' EXIT
manifest="$workdir/manifest.json"
rclone cat "${remote%/}/$base.manifest.json" > "$manifest"
rclone cat "${remote%/}/$base.manifest.json.sig" > "$manifest.sig"
if [[ -n "${2:-}" && "$2" != --identify ]]; then
  cmp -s "$manifest" "$2"
  cmp -s "$manifest.sig" "$2.sig"
fi
ssh-keygen -Y verify -f "${BACKUP_MANIFEST_ALLOWED_SIGNERS:?allowed signers required}" \
  -I "goofish-backup:${BACKUP_ENVIRONMENT:?environment required}" -n goofish-backup -s "$manifest.sig" < "$manifest" >/dev/null
checks=(--path "$manifest" --environment "$BACKUP_ENVIRONMENT" --manifest-object "$base.manifest.json"
  --database-fingerprint "${BACKUP_EXPECTED_DATABASE_FINGERPRINT:?source fingerprint required}")
if [[ "${2:-}" == --identify ]]; then
  node "$script_dir/backup-manifest.mjs" identify "${checks[@]}"
  exit 0
fi
node "$script_dir/backup-manifest.mjs" verify "${checks[@]}" >/dev/null
rclone cat "${remote%/}/$base.dump.age" | node "$script_dir/backup-manifest.mjs" check-object --path "$manifest" --kind database
rclone cat "${remote%/}/$base.config.tar.age" | node "$script_dir/backup-manifest.mjs" check-object --path "$manifest" --kind config
