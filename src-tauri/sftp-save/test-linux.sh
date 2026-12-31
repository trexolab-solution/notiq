#!/bin/sh
# Run in a disposable Linux environment with the native release helper as $1.
set -eu
[ "$(id -u)" = 0 ] || exit 1
bin=$1
script=$(tr -d '\r' < "$(dirname "$0")/bootstrap.sh")
size=$(wc -c < "$bin")
hash=$(sha256sum < "$bin")
hash=${hash%% *}
work=$(mktemp -d /root/notiq-save-test.XXXXXXXXXX)
file="$work/protected 'config'"
trap 'rm -f "$work/link" "$work/hard" "$file"; rmdir "$work"' EXIT
printf original > "$file"
chown 0:1 "$file"
chmod 0640 "$file"
expected=$(sha256sum < "$file")
expected=${expected%% *}

run() {
    {
        cat "$bin"
        printf '{"path":"%s","expected":"%s","size":%s}\n' "$1" "$expected" "$2"
        printf '%s' "$3"
    } | /usr/bin/sudo -k -n -- /bin/sh -c "$script" notiq-save "$size" "$hash" "$size" "$hash"
}

# A bad checksum must never reach the helper or consume the edit.
if cat "$bin" | /usr/bin/sudo -k -n -- /bin/sh -c "$script" notiq-save "$size" invalid "$size" invalid >/dev/null; then
    exit 1
fi
ln -s "$file" "$work/link"
run "$work/link" 3 bad | grep -q '^ERR unsafe$'
ln "$file" "$work/hard"
run "$file" 3 bad | grep -q '^ERR unsafe$'
rm "$work/hard"
run "$file" 8 short | grep -q '^ERR incomplete$'
chmod 0770 "$work"
run "$file" 3 bad | grep -q '^ERR unsafe$'
chmod 0700 "$work"
[ "$(cat "$file")" = original ]
run "$file" 7 updated | grep -q '^OK '
[ "$(cat "$file")" = updated ]
[ "$(stat -c '%u:%g:%a' "$file")" = '0:1:640' ]
run "$file" 3 bad | grep -q '^ERR changed$'
[ "$(cat "$file")" = updated ]
expected=$(sha256sum < "$file")
expected=${expected%% *}
run "$file" 0 '' | grep -q '^OK '
[ ! -s "$file" ]
echo 'Verified staging, digest rejection, links, unsafe directories, truncated input, stale content, metadata and empty saves.'
