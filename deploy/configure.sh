#!/bin/sh
set -eu
cd -- "$(dirname -- "$0")"

if [ "$#" -ne 1 ]; then
    echo 'Usage: sh ./configure.sh game.example.com' >&2
    exit 1
fi

if [ -e .env ] || [ -L .env ]; then
    echo '.env already exists; existing access key was not changed.' >&2
    exit 1
fi

domain=$1
case "$domain" in
    *[!A-Za-z0-9.-]*) echo 'Invalid character in DNS name.' >&2; exit 1 ;;
esac
# A fully qualified public DNS name, not a URL, IP address or wildcard.
if [ "${#domain}" -gt 253 ] || ! printf '%s' "$domain" | LC_ALL=C grep -Eq '^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$'; then
    echo 'Enter only a DNS name, e.g. game.example.com (no scheme, port or slash).' >&2
    exit 1
fi

umask 077
key=$(openssl rand -hex 32)
tmp=$(mktemp .env.XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
printf 'HOLDLAB_DOMAIN=%s\nHOLDLAB_ACCESS_KEY=%s\nHOLDLAB_SAVE_KEY=%s\n' "$domain" "$key" "$(openssl rand -hex 32)" > "$tmp"
# This is atomic and fails instead of overwriting an existing configuration.
ln -T -- "$tmp" .env
printf '%s\n' 'Configuration saved to .env (keep the access key private).'
