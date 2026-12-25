#!/bin/sh
# Checks build.sh and install.sh without changing the machine. Run as root: the helper only trusts root's own files.
set -eu
cd -- "$(dirname -- "$0")/.."
sh build.sh
root=$(mktemp -d)
chmod 0755 "$root"
helper=''
trap '[ -z "$helper" ] || kill "$helper" 2>/dev/null || true; rm -rf "$root"' EXIT
fail() { echo "FAILED: $*" >&2; exit 1; }

id=0123456789abcdef0123456789abcdef
# Any valid public key will do: nothing is approved here.
key=d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a

chmod -x dist/notiq-sudod dist/notiq-run 2>/dev/null || true
sh dist/install.sh --root "$root" --server-id "$id" --approver "$key" --allow alice
chmod -x dist/notiq-sudod dist/notiq-run 2>/dev/null || true
sh dist/install.sh --root "$root" --server-id "$id" --approver "$key" --allow alice
[ "$(cat "$root/etc/notiq/approvers")" = "$key" ] || fail "approvers"
sh dist/install.sh --root "$root" --server-id "$id" --approver "$key" --allow bot
[ "$(cat "$root/etc/notiq/approvers")" = "$key" ] || fail "approvers: added twice"
claude=$root/etc/claude-code/CLAUDE.md
[ ! -e "$claude" ] || fail "told agents unasked"
mkdir -p "$root/etc/claude-code" && echo "keep me" >"$claude"
for _ in 1 2; do sh dist/install.sh --root "$root" --server-id "$id" --approver "$key" --allow bot --tell-agents; done
[ "$(grep -c '^<!-- notiq:begin -->$' "$claude")" = 1 ] && grep -q notiq-run "$claude" && grep -qx "keep me" "$claude" || fail "agents note"
# A file that doesn't end in a newline gets the note on a line of its own; taking it out leaves the rest.
printf 'no newline' >"$claude"
sh dist/install.sh --root "$root" --server-id "$id" --approver "$key" --allow bot --tell-agents
[ "$(grep -c '^<!-- notiq:begin -->$' "$claude")" = 1 ] && grep -qx "no newline" "$claude" || fail "note after a line with no end"
NOTIQ_UPDATING=1 sh dist/install.sh --root "$root" --server-id "$id" --approver "${key%a}b" --allow alice
[ "$(cat "$root/etc/notiq/approvers")" = "$key" ] || fail "approvers: an update added one"
[ "$(cat "$root/etc/notiq/watchers")" = alice ] || fail "watchers: a later user took over"
sh dist/install.sh --root "$root" --server-id "$id" --approver "$key" --allow bot --watch carol
[ "$(cat "$root/etc/notiq/watchers")" = carol ] || fail "watchers: --watch"
[ "$(stat -c %a "$root/usr/local/libexec/notiq-sudod")" = 755 ] || fail "mode"
# Another computer joins with its own login: both may approve, and the first one's login still watches.
sh dist/install.sh --root "$root" --server-id "$id" --approver "${key%a}b" --allow dave --watch dave
[ "$(grep -c . "$root/etc/notiq/approvers")" = 2 ] || fail "approvers: a second computer"
[ "$(tr '\n' ' ' <"$root/etc/notiq/watchers")" = "carol dave " ] || fail "watchers: a second computer"
# A computer already listed that sets up again with another login replaces the old ones.
sh dist/install.sh --root "$root" --server-id "$id" --approver "$key" --allow erin --watch erin
[ "$(cat "$root/etc/notiq/watchers")" = erin ] || fail "watchers: a login not replaced"
if sh dist/install.sh --root "$root" --server-id "${id%f}e" --approver "$key" --allow alice 2>/dev/null; then fail "another id"; fi
if sh dist/install.sh --root "$root" --server-id "$id" --approver "$key" --allow 'a;id' 2>/dev/null; then fail "bad user"; fi
if ldd dist/notiq-sudod 2>/dev/null | grep -q '=>'; then fail "not static"; fi
if command -v systemd-analyze >/dev/null 2>&1; then
    # The unit names the installed path, which isn't there on this machine.
    sed "s|/usr/local/libexec|$root/usr/local/libexec|" "$root/etc/systemd/system/notiq-sudod.service" >"$root/notiq-sudod.service"
    cp "$root/etc/systemd/system/notiq-sudod.socket" "$root/"
    systemd-analyze verify "$root/notiq-sudod.socket" "$root/notiq-sudod.service" || fail "units"
fi

# The socket handed over the way systemd does it.
if command -v systemd-socket-activate >/dev/null 2>&1; then
    systemd-socket-activate -l "$root/s" "$root/usr/local/libexec/notiq-sudod" --config "$root/etc/notiq" &
    helper=$!
    for _ in $(seq 50); do [ -S "$root/s" ] && break; sleep 0.1; done
    code=0
    said=$(cd / && "$root/usr/local/bin/notiq-run" --socket "$root/s" --reason test -- /no/such/program 2>&1) || code=$?
    [ "$code" = 126 ] && echo "$said" | grep -q "no program" || fail "activation: $code $said"
    echo "socket activation works"
fi

sh dist/install.sh --root "$root" --remove
[ ! -e "$root/etc/notiq" ] && [ ! -e "$root/usr/local/bin/notiq-run" ] || fail "remove"
# The packaged form holds the same three files, ready to install.
mkdir "$root/pkg"
tar -xzf "dist/notiq-helper-$(uname -m).tar.gz" -C "$root/pkg" --no-same-owner --no-same-permissions
sh "$root/pkg/install.sh" --root "$root" --server-id "$id" --approver "$key" --allow alice
echo "install.sh: all checks passed"
