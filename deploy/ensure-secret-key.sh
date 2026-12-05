#!/bin/sh
set -eu

config=${1:-/etc/x2/x2.env}
test -f "$config"
(
  flock -x 9
  status=0
  assignments=$(grep -E '^[[:space:]]*(export[[:space:]]+)?X2_SECRET_KEY[[:space:]]*=' "$config") || status=$?
  case "$status" in
    0)
      printf '%s\n' "$assignments" | while IFS= read -r assignment; do
        key=$(printf '%s\n' "${assignment#*=}" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
        case "$key" in
          \"*\"|\'*\') key=${key#?}; key=${key%?} ;;
        esac
        if ! printf '%s\n' "$key" | grep -Eq '^[A-Za-z0-9+/]{43}=$' ||
          [ "$(printf '%s' "$key" | openssl base64 -d -A | openssl base64 -A)" != "$key" ]; then
          printf '%s\n' 'X2_SECRET_KEY must be 32 bytes encoded as base64' >&2
          exit 1
        fi
      done
      exit 0
      ;;
    1) ;;
    *) exit "$status" ;;
  esac

  key=$(openssl rand -base64 32)
  printf '\nX2_SECRET_KEY=%s\n' "$key" >&9
) 9>>"$config"
