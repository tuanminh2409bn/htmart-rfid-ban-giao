#!/bin/bash
set -eu
cd "$(dirname "$0")"
case "$(/usr/bin/uname -m)" in
  arm64) cpu=arm64 ;;
  x86_64) cpu=x64 ;;
  *) echo "CPU macOS chưa được hỗ trợ." >&2; exit 1 ;;
esac
exec "runtime/mac-$cpu/node" app/connector-fx9600/setup.mjs install "$@"
