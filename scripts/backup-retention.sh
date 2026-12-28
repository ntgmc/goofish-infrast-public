#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export LC_ALL=C
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
remote="${BACKUP_VERIFY_REMOTE:?read-only verification remote required}"
mode="${1:---plan}"
case "$mode" in
  --check-month) [[ "$2" =~ ^[0-9]{4}-[0-9]{2}$ ]] || exit 2 ;;
  --plan) ;;
  --apply)
    cleanup="${BACKUP_CLEANUP_REMOTE:?separate cleanup remote required}"
    upload="${BACKUP_S3_REMOTE:?upload remote name required for comparison}"
    [[ "${cleanup%%:*}" != "${remote%%:*}" && "${cleanup%%:*}" != "${upload%%:*}" ]] || exit 2 ;;
  *) exit 2 ;;
esac
export BACKUP_TMPDIR="${BACKUP_TMPDIR:-/run/goofish-backup}"
workdir="$(mktemp -d "$BACKUP_TMPDIR/retention.XXXXXX")"
trap 'rm -rf "$workdir"' EXIT
# Finish the listing before planning anything, including when the remote emits partial output.
rclone lsf --files-only --recursive --max-depth 2 "${remote%/}" > "$workdir/files" \
  || { printf '[retention] listing failed, cleanup paused\n' >&2; exit 1; }
while IFS= read -r path; do
  if [[ "$path" =~ ^((daily|monthly)/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z)\.(dump\.age|config\.tar\.age|manifest\.json|manifest\.json\.sig)$ ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
  fi
done < "$workdir/files" | sort -ru > "$workdir/sets"
[[ -s "$workdir/sets" ]] || { printf '[retention] no recognizable sets\n' >&2; exit 1; }
declare -A periods=() counts=([daily]=0 [monthly]=0) limits=([daily]=35 [monthly]=12)
failed=false
: > "$workdir/surplus"
while IFS= read -r base; do
  prefix="${base%/*}"
  stamp="${base#*/}"
  if [[ "$mode" == --check-month && "$base" != monthly/"$2"-* ]]; then continue; fi
  if ! bash "$script_dir/verify-backup-set.sh" "$base"; then
    printf '[retention] incomplete or unverifiable %s\n' "$base" >&2
    failed=true
    continue
  fi
  if [[ "$mode" == --check-month ]]; then exit 0; fi
  period="${stamp:0:10}"
  if [[ "$prefix" == monthly ]]; then period="${stamp:0:7}"; fi
  if [[ -z "${periods[$period]:-}" && ${counts[$prefix]} -lt ${limits[$prefix]} ]]; then
    periods[$period]=1
    counts[$prefix]=$((counts[$prefix] + 1))
  else
    printf '%s\n' "$base" >> "$workdir/surplus"
  fi
done < "$workdir/sets"
if [[ "$mode" == --check-month ]]; then exit 10; fi
printf '[retention] verified periods daily=%s monthly=%s\n' "${counts[daily]}" "${counts[monthly]}"
[[ "$failed" == false ]] || { printf '[retention] cleanup paused\n' >&2; exit 1; }
while IFS= read -r base; do
  prefix="${base%/*}"
  if [[ ${counts[$prefix]} -lt ${limits[$prefix]} ]]; then continue; fi
  printf '[retention] surplus %s\n' "$base"
  [[ "$mode" == --apply ]] || continue
  for suffix in manifest.json.sig manifest.json config.tar.age dump.age; do
    rclone deletefile "${cleanup%/}/$base.$suffix" || { printf '[retention] delete failed for %s\n' "$base" >&2; exit 1; }
  done
done < "$workdir/surplus"
