#!/bin/sh
# Installs (or removes) the Notiq root helper on a Linux server with systemd.
#
#   sudo sh install.sh --server-id ID --approver KEY --allow USER [--allow USER…] [--watch USER]
#   sudo sh install.sh --remove
#
# --allow lets a user ask. --watch names the one user that may see what is asked and pass the answers on: the account
# Notiq logs in as. Without it that is the first --allow of the first install.
#
# Notiq shows the line with ID and KEY filled in. Run it from the provider's web console or a root login, not from the
# account an AI agent uses: whoever controls that account could watch the password or swap the programs.
# notiq-sudod and notiq-run must be next to this script (build.sh puts them there).
#
# --root DIR only lays the files out under DIR and touches nothing else; it is for tests.
set -eu
umask 022

die() { echo "install.sh: $*" >&2; exit 1; }
hex() { [ "${#1}" -eq "$2" ] && case "$1" in *[!0-9a-f]*) false ;; *) true ;; esac; }

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
root='' server_id='' approver='' allow='' watch='' remove='' tell=''
while [ $# -gt 0 ]; do
    case "$1" in
        --server-id) server_id=${2:?}; shift 2 ;;
        --approver) approver=${2:?}; shift 2 ;;
        --allow)
            case "${2:?}" in -* | *[!a-z0-9_-]*) die "not a user name: $2" ;; esac
            allow="$allow $2"; shift 2 ;;
        --watch)
            case "${2:?}" in -* | *[!a-z0-9_-]*) die "not a user name: $2" ;; esac
            watch=$2; shift 2 ;;
        --root) root=${2:?}; shift 2 ;;
        --remove) remove=yes; shift ;;
        --tell-agents) tell=yes; shift ;;
        *) die "unknown option $1" ;;
    esac
done

real() { [ -z "$root" ]; }
if real; then
    [ "$(id -u)" -eq 0 ] || die "run this as root"
    [ -d /run/systemd/system ] || die "this server doesn't run systemd"
fi

libexec=$root/usr/local/libexec
bin=$root/usr/local/bin
config=$root/etc/notiq
units=$root/etc/systemd/system

# Keeps one marked part of a file of instructions for AI agents: sh -s FILE add|remove. Everything else in the file
# stays. Run as the file's owner, so that a link planted there leads only where that user could write anyway.
note() {
    cat <<'SCRIPT'
set -eu
file=$1 begin='<!-- notiq:begin -->' end='<!-- notiq:end -->'
[ -d "$(dirname -- "$file")" ] || exit 0
# A pipe or a device put there would hold this open.
if [ -e "$file" ] && [ ! -f "$file" ]; then exit 0; fi
# Taking out: only a file that has our part is touched.
[ "$2" = add ] || grep -qxF "$begin" "$file" 2>/dev/null || exit 0
new=$(mktemp)
if [ -f "$file" ]; then
    # Cut only where both marks are there: a lone one must not take the rest of the file with it.
    if grep -qxF "$begin" "$file" && grep -qxF "$end" "$file"; then
        sed "/^$begin\$/,/^$end\$/d" "$file" >"$new"
    else
        cat "$file" >"$new"
    fi
fi
if [ "$2" = add ]; then
    # The mark has to start a line of its own.
    if [ -s "$new" ] && [ -n "$(tail -c1 "$new")" ]; then echo >>"$new"; fi
    {
        echo "$begin"
        cat <<'NOTE'
========== NOTIQ: ROOT COMMANDS (added by Notiq) ==========

## Root commands (Notiq)

`sudo` is not for you here. Never ask for, type or look for a password.
To run something as root, ask the user through `notiq-run`:

```bash
cd / && notiq-run --reason "What: install the nginx web server
Why: the site needs it to answer requests
Changes: installs the nginx package and starts its service
Undo: apt-get remove nginx" -- /usr/bin/apt-get install -y nginx
```

- `--reason` is what the user reads before approving. Write it as those four lines, starting with exactly `What:`,
  `Why:`, `Changes:` and `Undo:`, the rest in the user's language. One plain sentence each, at most 500 characters
  in all. Under `Changes:` name the files, services or users touched; under `Undo:` your backup or how to revert, or
  "nothing changes". Don't repeat the command.
- Ask only when root is really needed. One task per request, and one request at a time.
- The user has 2 minutes to answer, then the command runs. Give your shell a timeout of at least 10 minutes. If
  your wait is cut off, an approved command keeps running: check what it did before asking again.
- Run from `/`, with full paths. Every path you name, also inside `sh -c` text, must be changeable by root only,
  so no paths in a home folder or `/tmp`.
- The command gets no input and a clean environment, with `HOME=/root`: use flags such as `-y`, not `~`, `$HOME`
  or your own variables.
- Call the program directly. Use `/bin/sh -c '...'` only for pipes or several steps.
- If you must name a path in a home folder, say in a config you write, put the steps and the new content in a
  script of your own (16 KB at most) and ask for `/bin/sh /full/path/script.sh`, with no option before the path.
  It runs from a copy, and the user sees only that script: don't have it copy, include or run a file others can
  change.
- Exit code 126 with a message from `notiq-run`: if it says `denied` or `nobody answered`, stop and tell the user.
  If it names a mistake in the request, such as a path, fix that and ask once more. Never find another way to root.
- Exit code 125: Notiq's helper can't be reached. Tell the user.

======================== END NOTIQ ========================
NOTE
        echo "$end"
    } >>"$new"
fi
if [ -s "$new" ]; then cat "$new" >"$file"; else rm -f "$file"; fi
rm -f "$new"
SCRIPT
}

# Claude Code reads the first for every user, and only root can change it. Codex has a file per user.
tell_agents() {
    claude=$root/etc/claude-code/CLAUDE.md
    if [ "$1" = add ]; then mkdir -p "$(dirname -- "$claude")"; chmod 0755 "$(dirname -- "$claude")"; fi
    note | sh -s -- "$claude" "$1" || echo "Warning: couldn't write $claude." >&2
    if [ "$1" = add ] && [ -f "$claude" ]; then chmod 0644 "$claude"; fi
    if ! real; then return 0; fi
    for user in $2; do
        home=$(getent passwd "$user" | cut -d: -f6)
        if [ -d "$home/.codex" ]; then
            note | runuser -u "$user" -- setsid -w sh -s -- "$home/.codex/AGENTS.md" "$1" ||
                echo "Warning: couldn't write $user's Codex instructions." >&2
        fi
    done
}

if [ -n "$remove" ]; then
    # Who was let in is read from the group, before it goes.
    users=$(if real; then getent group notiq | cut -d: -f4 | tr ',' ' '; fi)
    if real; then
        systemctl disable --now notiq-sudod.socket 2>/dev/null || true
        systemctl stop notiq-sudod.service 2>/dev/null || true
    fi
    rm -f "$libexec/notiq-sudod" "$bin/notiq-run" "$units/notiq-sudod.socket" "$units/notiq-sudod.service"
    # systemd leaves the socket file behind.
    rm -rf "$config" "$root/run/notiq"
    if real; then
        systemctl daemon-reload
        groupdel notiq 2>/dev/null || true
    fi
    # Last: a file that can't be written must not leave the helper in place.
    tell_agents remove "$users" || echo "Warning: couldn't take the note out of the agents' files." >&2
    echo "The Notiq helper is removed."
    exit 0
fi

hex "$server_id" 32 || die "--server-id must be the 32 characters Notiq shows"
hex "$approver" 64 || die "--approver must be the 64 characters Notiq shows"
[ -n "$allow" ] || die "name who may talk to the helper with --allow USER"
[ -f "$here/notiq-sudod" ] && [ -f "$here/notiq-run" ] || die "notiq-sudod and notiq-run aren't next to this script"
# Root runs what is here, so nobody else may be able to change it, or swap the folder, while it does.
if real; then
    for item in "$here/install.sh" "$here/notiq-sudod" "$here/notiq-run" "$here"; do
        while :; do
            [ "$(stat -c %u "$item")" = 0 ] && [ -z "$(find "$item" -maxdepth 0 -perm /022)" ] ||
                die "$item can be changed by a user other than root. Copy the folder somewhere only root can (see Notiq), check the files there, and run that copy."
            [ "$item" = / ] && break
            item=$(dirname -- "$item")
        done
    done
    for user in $allow $watch; do id "$user" >/dev/null 2>&1 || die "there is no user $user"; done
fi
# One server has one id: another one means it was set up from another entry or vault.
if [ -f "$config/server_id" ] && [ "$(cat "$config/server_id")" != "$server_id" ]; then
    die "already set up with another server id; run with --remove first"
fi

mkdir -p "$libexec" "$bin" "$config" "$units"
# Each file is written beside its place and renamed into it: cut off half way, the old one is still whole.
put() { cat >"$1.new" && chmod "$2" "$1.new" && mv -f "$1.new" "$1"; }
put "$libexec/notiq-sudod" 0755 <"$here/notiq-sudod"
put "$bin/notiq-run" 0755 <"$here/notiq-run"
echo "$server_id" | put "$config/server_id" 0644
# Another computer joining a server that is already set up: the first one's login must keep watching.
joining=''
if grep -q . "$config/approvers" 2>/dev/null && ! grep -qE "^$approver( |\$)" "$config/approvers"; then joining=1; fi
# A line is a key and, for one added later, that computer's name.
# An update changes programs only: who may approve is changed by asking for exactly that.
if [ -z "${NOTIQ_UPDATING:-}" ] && ! grep -qE "^$approver( |\$)" "$config/approvers" 2>/dev/null; then
    { cat "$config/approvers" 2>/dev/null || true; echo "$approver"; } | put "$config/approvers" 0644
fi
if [ -n "$watch" ]; then
    { [ -z "$joining" ] || cat "$config/watchers" 2>/dev/null || true; echo "$watch"; } | sort -u | put "$config/watchers" 0644
elif [ ! -s "$config/watchers" ]; then
    set -- $allow
    echo "$1" | put "$config/watchers" 0644
fi
chmod 0755 "$config"
chmod 0644 "$config/server_id" "$config/approvers" "$config/watchers"

put "$units/notiq-sudod.socket" 0644 <<'UNIT'
[Unit]
Description=Notiq root helper (socket)

[Socket]
ListenStream=/run/notiq/sudo.sock
SocketMode=0660
SocketGroup=notiq
DirectoryMode=0755

[Install]
WantedBy=sockets.target
UNIT

put "$units/notiq-sudod.service" 0644 <<'UNIT'
[Unit]
Description=Notiq root helper
Requires=notiq-sudod.socket

[Service]
ExecStart=/usr/local/libexec/notiq-sudod
# Only the helper itself is stopped: a service an approved command started stays up.
KillMode=process
UNIT
sync

if ! real; then
    [ -z "$tell" ] || tell_agents add ''
    echo "Files laid out under $root."
    exit 0
fi

groupadd -f --system notiq
# Once each: the one who asks may be the one who watches.
for user in $(printf '%s\n' $allow $watch | sort -u); do
    usermod -aG notiq "$user"
    # The approvals protect nothing if the user can become root without them.
    for group in $(id -nG "$user"); do
        case "$group" in docker | lxd | disk) echo "Warning: $user is in the $group group, which is as good as root." >&2 ;; esac
    done
    if command -v sudo >/dev/null 2>&1 && sudo -l -U "$user" 2>/dev/null | grep -q NOPASSWD; then
        echo "Warning: $user can use sudo without a password." >&2
    elif id -nG "$user" | tr ' ' '\n' | grep -qxE 'sudo|wheel|admin'; then
        echo "Warning: $user can use sudo. Whoever controls that account can watch the password being typed; an AI agent belongs on an account without sudo." >&2
    fi
done
chown -R root:root "$config"
systemctl daemon-reload
systemctl enable --now notiq-sudod.socket
# Run by the helper itself (an update from Notiq), restarting it would cut off this and any other command under way.
# It leaves by itself once it is idle and sees it was replaced.
[ -n "${NOTIQ_UPDATING:-}" ] || systemctl try-restart notiq-sudod.service
if [ -n "$tell" ]; then
    tell_agents add "$(printf '%s\n' $allow $watch | sort -u)" || echo "Warning: couldn't write the note for AI agents." >&2
    echo "AI agents on this server are told to ask through notiq-run."
fi
[ -z "$joining" ] || [ -n "${NOTIQ_UPDATING:-}" ] || echo "This server was already set up: this computer was added to the ones that approve."
echo "Installed. Users added to the notiq group must log in again:$allow"
