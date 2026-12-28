#!/usr/bin/env bash

set -Eeuo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
fake_bin="$workdir/bin"
mkdir -p "$fake_bin" "$workdir/tmpfs" "$workdir/app"

cat > "$fake_bin/pg_dump" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$@" > "$PG_DUMP_ARGUMENTS"
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--file" ]]; then printf 'dump' > "$2"; exit 0; fi
  shift
done
exit 1
EOF
cat > "$fake_bin/pg_restore" <<'EOF'
#!/usr/bin/env bash
[[ "${FAIL_PG_RESTORE:-}" != "1" ]]
EOF
cat > "$fake_bin/psql" <<'EOF'
#!/usr/bin/env bash
if [[ "$*" == *goofish_restore* ]]; then printf '0\n'; else printf 'completed:%s\n' "$FIXTURE_CHECKSUM"; fi
EOF
cat > "$fake_bin/age" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
output=''
input="${!#}"
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--output" ]]; then output="$2"; shift 2; continue; fi
  shift
done
cp "$input" "$output"
EOF
cat > "$fake_bin/rclone" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
case "$1" in
  copyto) mkdir -p "$(dirname "$3")"; cp "$2" "$3" ;;
  lsf)
    [[ "${!#}" == "$BACKUP_VERIFY_REMOTE" ]]
    find -L "$BACKUP_VERIFY_REMOTE" -mindepth 2 -maxdepth 2 -type f -printf '%P\n'
    [[ "${LIST_FAILURE:-}" != 1 ]] ;;
  deletefile)
    [[ "$2" == "$BACKUP_CLEANUP_REMOTE/"* && "${DENY_DELETE:-}" != 1 ]]
    rm -- "$2" ;;
  cat)
    [[ "$2" == "$BACKUP_VERIFY_REMOTE/"* ]]
    if [[ "${MISSING_SIGNATURE:-}" == 1 && "$2" == *.sig ]]; then exit 1; fi
    if [[ "${CORRUPT_OBJECT:-}" == 1 && "$2" == *.dump.age ]]; then printf 'oops'; exit 0; fi
    cat "$2" ;;
  *) exit 1 ;;
esac
EOF
cat > "$fake_bin/ssh-keygen" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "$2" == verify ]]; then cat >/dev/null; [[ "${BAD_SIGNATURE:-}" != 1 ]]; exit 0; fi
input="${!#}"
printf 'fixture signature' > "$input.sig"
EOF
cat > "$fake_bin/date" <<'EOF'
#!/usr/bin/env bash
if [[ -n "${FIXED_UTC:-}" ]]; then printf '%s\n' "$FIXED_UTC"; else /usr/bin/date "$@"; fi
EOF
cat > "$fake_bin/curl" <<'EOF'
#!/usr/bin/env bash
touch "$HEARTBEAT_FILE"
EOF
cat > "$fake_bin/findmnt" <<'EOF'
#!/usr/bin/env bash
printf 'tmpfs\n'
EOF
chmod +x "$fake_bin"/*

printf 'DATABASE_URL=postgresql://example\n' > "$workdir/backend.env"
printf 'fixture signing key\n' > "$workdir/signing-key"
export PATH="$fake_bin:$PATH"
export BACKUP_S3_REMOTE="$workdir/remote"
export BACKUP_VERIFY_REMOTE="$workdir/readonly"
ln -s "$BACKUP_S3_REMOTE" "$BACKUP_VERIFY_REMOTE"
export BACKUP_MANIFEST_ALLOWED_SIGNERS="$workdir/signing-key"
export BACKUP_AGE_RECIPIENT='age1testrecipient'
export BACKUP_HEALTHCHECK_URL='https://healthcheck.invalid/test'
export BACKUP_ENVIRONMENT='test'
export BACKUP_MANIFEST_SIGNING_KEY="$workdir/signing-key"
export BACKUP_DATABASE_URL='postgresql://backup_user:fixture-secret@db.example.test:5432/goofish'
export BACKUP_GIT_SHA='0123456789abcdef0123456789abcdef01234567'
export BACKUP_TMPDIR="$workdir/tmpfs"
export BACKUP_CONFIG_PATHS="$workdir/backend.env"
export HEARTBEAT_FILE="$workdir/heartbeat"
export APP_DIR="$workdir/app"
export PG_DUMP_ARGUMENTS="$workdir/pg-dump-arguments"
export BACKUP_EXPECTED_DATABASE_FINGERPRINT
BACKUP_EXPECTED_DATABASE_FINGERPRINT="$(node "$repo_root/scripts/write-pg-service.mjs" \
  --url-env BACKUP_DATABASE_URL --output "$workdir/expected.service" --service expected)"

export FIXED_UTC='2026-08-03T120000Z'
export FIXTURE_CHECKSUM
FIXTURE_CHECKSUM="$(node "$repo_root/scripts/backup-manifest.mjs" contract --field checksum)"
if FIXTURE_CHECKSUM="$(printf '%064d' 0)" bash "$repo_root/scripts/backup-postgres.sh"; then exit 1; fi
bash "$repo_root/scripts/backup-postgres.sh"
test -f "$workdir/heartbeat"
test -f "$BACKUP_S3_REMOTE/monthly/$FIXED_UTC.manifest.json.sig"
monthly="$BACKUP_S3_REMOTE/monthly/$FIXED_UTC.manifest.json"
cp "$monthly" "$workdir/current.json"
node -e 'const fs=require("node:fs"),file=process.argv[1],m=JSON.parse(fs.readFileSync(file));m.database.schema_version="2025-01-01.1";fs.writeFileSync(file,JSON.stringify(m))' "$monthly"
identify=(bash "$repo_root/scripts/verify-backup-set.sh" "monthly/$FIXED_UTC")
"${identify[@]}" --identify | grep -F '"schema_version":"2025-01-01.1"' >/dev/null
if BAD_SIGNATURE=1 "${identify[@]}" --identify || "${identify[@]}"; then exit 1; fi
mv "$workdir/current.json" "$monthly"
test -n "$(find "$workdir/remote/daily" -name '*.dump.age' -print -quit)"
test -n "$(find "$workdir/remote/daily" -name '*.config.tar.age' -print -quit)"
test -n "$(find "$workdir/remote/daily" -name '*.manifest.json' -print -quit)"
test -n "$(find "$workdir/remote/daily" -name '*.manifest.json.sig' -print -quit)"
grep -Fx -- '--dbname=service=goofish_backup' "$PG_DUMP_ARGUMENTS" >/dev/null
if grep -F 'fixture-secret' "$PG_DUMP_ARGUMENTS" >/dev/null; then
  printf 'database password leaked into pg_dump arguments\n' >&2
  exit 1
fi

export RESTORE_DATABASE_URL='postgresql://restore_user@db.example.test:5432/empty'
export RESTORE_TMPDIR="$workdir/tmpfs" RESTORE_MAINTENANCE_LOCK_FILE="$workdir/restore.lock"
export RESTORE_AGE_IDENTITY="$workdir/signing-key" RESTORE_MANIFEST_ALLOWED_SIGNERS="$workdir/signing-key"
export RESTORE_CONFIG_OUTPUT_DIR="$workdir/recovered"
target="$(node "$repo_root/scripts/write-pg-service.mjs" --url-env RESTORE_DATABASE_URL --output "$workdir/restore.service" --service expected)"
manifest="$(find "$workdir/remote/daily" -name '*.manifest.json' -printf '%f' -quit)"
bash "$repo_root/scripts/restore-postgres.sh" --manifest-object "daily/$manifest" --environment test \
  --expected-target-fingerprint "$target" --change-id roundtrip --confirm-empty-target
cmp "$workdir/backend.env" "$RESTORE_CONFIG_OUTPUT_DIR/$workdir/backend.env"

rm -f "$workdir/heartbeat"
export FIXED_UTC='2026-08-04T120000Z'
bash "$repo_root/scripts/backup-postgres.sh"
test "$(find "$BACKUP_S3_REMOTE/monthly" -name '*.sig' | wc -l)" -eq 1
rm "$workdir/heartbeat"
for fault in MISSING_SIGNATURE CORRUPT_OBJECT BAD_SIGNATURE LIST_FAILURE; do
  if env "$fault=1" bash "$repo_root/scripts/backup-postgres.sh"; then exit 1; fi
  test ! -e "$workdir/heartbeat"
done
if BACKUP_VERIFY_REMOTE="$BACKUP_S3_REMOTE" bash "$repo_root/scripts/backup-postgres.sh"; then exit 1; fi
export BACKUP_CLEANUP_REMOTE="$workdir/cleanup"
ln -s "$BACKUP_S3_REMOTE" "$BACKUP_CLEANUP_REMOTE"
retention="$repo_root/scripts/backup-retention.sh"
# Synthetic complete sets use the same fixture ciphertext, with each manifest bound to its own paths.
node --input-type=module <<'EOF'
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
const root = process.env.BACKUP_S3_REMOTE
for (const [prefix, count] of [['daily', 36], ['monthly', 13]]) {
  const original = `${root}/${prefix}/2026-08-03T120000Z`
  const manifest = JSON.parse(readFileSync(`${original}.manifest.json`))
  for (let i = 1; i < count; i++) {
    const date = new Date('2026-08-03T12:00:00Z')
    if (prefix === 'daily') date.setUTCDate(3 - i)
    else date.setUTCMonth(7 - i)
    const id = `${date.toISOString().slice(0, 10)}T120000Z`
    manifest.backup_id = id
    manifest.created_at = date.toISOString()
    manifest.objects.database.path = `${prefix}/${id}.dump.age`
    manifest.objects.config.path = `${prefix}/${id}.config.tar.age`
    for (const suffix of ['dump.age', 'config.tar.age', 'manifest.json.sig']) copyFileSync(`${original}.${suffix}`, `${root}/${prefix}/${id}.${suffix}`)
    writeFileSync(`${root}/${prefix}/${id}.manifest.json`, JSON.stringify(manifest))
  }
}
EOF
before="$(find "$BACKUP_S3_REMOTE" -type f | wc -l)"
if LIST_FAILURE=1 bash "$retention" --apply; then exit 1; fi
test "$(find "$BACKUP_S3_REMOTE" -type f | wc -l)" -eq "$before"
partial="$BACKUP_S3_REMOTE/daily/2026-08-05T120000Z.manifest.json"
cp "$BACKUP_S3_REMOTE/daily/$manifest" "$partial"
if bash "$retention" --apply; then exit 1; fi
rm "$partial"
bash "$retention" --plan
if DENY_DELETE=1 bash "$retention" --apply; then exit 1; fi
test "$(find "$BACKUP_S3_REMOTE" -type f | wc -l)" -eq "$before"
bash "$retention" --apply
test "$(find "$BACKUP_S3_REMOTE/daily" -type f | wc -l)" -eq 140
test "$(find "$BACKUP_S3_REMOTE/monthly" -type f | wc -l)" -eq 48
test -f "$BACKUP_S3_REMOTE/daily/$FIXED_UTC.manifest.json.sig"
test -f "$BACKUP_S3_REMOTE/monthly/2026-08-03T120000Z.manifest.json.sig"
mkdir "$workdir/conf"
ln -s "$workdir/backend.env" "$workdir/conf/enabled"
ln -s "$workdir/conf" "$workdir/linked-directory"
for path in "$workdir/conf/enabled" "$workdir/conf" "$workdir/linked-directory/enabled"; do
  if BACKUP_CONFIG_PATHS="$path" bash "$repo_root/scripts/backup-postgres.sh"; then exit 1; fi
  test ! -e "$workdir/heartbeat"
done
ln "$workdir/backend.env" "$workdir/conf/hard"
tar -cf "$workdir/links.tar" -C "$workdir" backend.env conf/hard
if bash "$repo_root/scripts/check-config-archive.sh" "$workdir/links.tar"; then exit 1; fi
if BACKUP_CONFIG_PATHS="$workdir/conf/hard" bash "$repo_root/scripts/backup-postgres.sh"; then exit 1; fi
rm "$workdir/conf/hard"
if FAIL_PG_RESTORE=1 bash "$repo_root/scripts/backup-postgres.sh"; then
  printf 'backup unexpectedly succeeded after validation failure\n' >&2
  exit 1
fi
test ! -e "$workdir/heartbeat"
