set -eu
umask 077

fail() {
    printf "Barktail agent: %s\n" "$1" >&2
    exit 1
}

# Resolve system utilities independently of the remote login's custom PATH.
# The agent inherits the original PATH for Git.
login_path=${PATH:-/usr/bin:/bin}
PATH=/usr/bin:/bin
export PATH

os=$(uname -s) || fail "Could not determine the operating system."
arch=$(uname -m) || fail "Could not determine the CPU architecture."
case "$os:$arch" in
    Darwin:x86_64) digest=$2 ;;
    Darwin:arm64|Darwin:aarch64) digest=$3 ;;
    Linux:x86_64) digest=$4 ;;
    Linux:aarch64|Linux:arm64) digest=$5 ;;
    *) fail "Unsupported SSH device ($os $arch). Barktail supports macOS and Linux on x86-64 and ARM64." ;;
esac
case "$digest" in
    -) fail "This Barktail build has no agent for $os $arch." ;;
    *[!0-9a-f]*) fail "Invalid agent checksum." ;;
esac
[ "${#digest}" -eq 64 ] || fail "Invalid agent checksum."

if command -v sha256sum >/dev/null 2>&1; then
    checksum() { sha256sum; }
elif command -v shasum >/dev/null 2>&1; then
    checksum() { shasum -a 256; }
else
    fail "Could not find sha256sum or shasum in the remote system path."
fi

uid=$(id -u) || fail "Could not determine the SSH account's user ID."
owned_mode() {
    case "$os" in
        Darwin) metadata=$(stat -f "%u:%Lp" "$1") || return 1 ;;
        Linux) metadata=$(stat -c "%u:%a" "$1") || return 1 ;;
    esac
    case "$metadata" in
        "$uid":*) printf "%s\n" "${metadata#*:}" ;;
        *) return 1 ;;
    esac
}

safe_parent() {
    [ -d "$1" ] && [ ! -L "$1" ] || return 1
    case "$(owned_mode "$1")" in
        *[0145][0145]) return 0 ;;
        *) return 1 ;;
    esac
}

make_directory() {
    [ -d "$1" ] || mkdir -m 700 "$1" 2>/dev/null || [ -d "$1" ] ||
        fail "Could not create the Barktail cache under \$HOME/.cache/barktail."
}

case "${HOME:-}" in
    /*) cd -P "$HOME" || fail "Could not open the SSH account's home directory." ;;
    *) fail "The SSH account needs an absolute home directory." ;;
esac
safe_parent . || fail "The home directory must be owned by the SSH user and writable only by that user."
make_directory ./.cache
safe_parent ./.cache || fail "\$HOME/.cache must be a directory owned by the SSH user and writable only by that user."
cd ./.cache
make_directory ./barktail
[ ! -L ./barktail ] && [ "$(owned_mode ./barktail)" = 700 ] ||
    fail "\$HOME/.cache/barktail must be a directory owned by the SSH user with mode 700."
cd ./barktail || fail "Could not open the Barktail cache under \$HOME/.cache/barktail."

agent="./barktail-agent-$digest"
require_regular_entry() {
    [ ! -L "$agent" ] && { [ ! -e "$agent" ] || [ -f "$agent" ]; } ||
        fail "The Barktail agent cache entry must be a regular file."
}

matches_digest() {
    actual=$(checksum < "$1") || return 1
    [ "${actual%% *}" = "$digest" ]
}

require_regular_entry
case "$1" in
    launch)
        if [ -f "$agent" ] && [ "$(owned_mode "$agent")" = 700 ] && matches_digest "$agent"; then
            PATH=$login_path
            exec "$agent"
        fi
        printf "barktail-agent-cache-miss %s %s\n" "$os" "$arch" >&2
        exit 76
        ;;
    install)
        stage=$(mktemp -d ./.install.XXXXXXXX) || fail "Could not stage the Barktail agent in the cache."
        incoming="$stage/barktail-agent"
        cleanup() {
            rm -f "$incoming"
            rmdir "$stage"
        }
        trap cleanup 0
        trap "exit 1" HUP INT TERM
        cat > "$incoming" || fail "Could not receive the Barktail agent."
        matches_digest "$incoming" || fail "The uploaded Barktail agent failed checksum verification."
        chmod 700 "$incoming" || fail "Could not make the Barktail agent executable."
        require_regular_entry
        # The staging directory and destination share a filesystem. Each
        # concurrent installer publishes a complete, verified executable.
        mv -f "$incoming" "$agent" || fail "Could not install the Barktail agent."
        ;;
    *) fail "Unknown bootstrap operation." ;;
esac
