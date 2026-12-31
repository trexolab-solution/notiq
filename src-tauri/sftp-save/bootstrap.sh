# Runs once under sudo. The four arguments are sizes and digests from the desktop build.
set -efu
PATH=/usr/bin:/bin
LC_ALL=C
export PATH LC_ALL
umask 077
cd /
case "$(uname -m)" in
    x86_64) arch=x86_64; size=$1; expected=$2 ;;
    aarch64|arm64) arch=aarch64; size=$3; expected=$4 ;;
    *) printf 'ERR arch\n'; exit 0 ;;
esac
# Private root-owned staging area. Never run from a user-writable directory.
dir=$(mktemp -d /.notiq-save.XXXXXXXXXXXX) || exit 1
trap 'rm -f "$dir/save"; rmdir "$dir"' EXIT
trap 'exit 1' HUP INT TERM
printf 'NOTIQ_HELPER %s\n' "$arch"
head -c "$size" > "$dir/save"
actual=$(sha256sum < "$dir/save")
[ "${actual%% *}" = "$expected" ] || exit 1
chmod 500 "$dir/save"
"$dir/save"
