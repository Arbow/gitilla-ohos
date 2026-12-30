#!/usr/bin/env bash
set -eu
source "$(dirname "$0")/env.sh"
target=127.0.0.1:$(param get persist.hdc.port | tr -dc '0-9')
if ! hdc list targets -v | grep -F "$target" | grep -q Connected; then hdc tconn "$target" >&2; fi
hdc -t "$target" "$@"
