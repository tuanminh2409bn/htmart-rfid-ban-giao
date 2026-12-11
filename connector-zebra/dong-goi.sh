#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 ]]; then
  echo "Dùng dong-goi.sh <thư mục Node.js dist hoặc runtime của bản Zebra trước> <thư mục ZebraUsb build> <đường dẫn ZIP tuyệt đối>" >&2
  exit 1
fi
dist="$(cd "$1" && pwd)"
build="$(cd "$2" && pwd)"
output="$3"
[[ "$output" = /* && "$output" = *.zip && ! -e "$output" ]]

src="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$src")"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
pack="$stage/HTMart-Zebra-Connector"
mkdir -p "$pack/app/connector-zebra/bin" "$pack/app/poc" "$pack/runtime"

version=v24.22.3
if [[ -f "$dist/SHASUMS256.txt" ]]; then
  (
    cd "$dist"
    rg "  node-$version-(darwin-(arm64|x64)\.tar\.gz|win-(arm64|x64)\.zip)$" SHASUMS256.txt > "$pack/runtime/NODE-SHASUMS256.txt"
    test "$(wc -l < "$pack/runtime/NODE-SHASUMS256.txt")" -eq 4
    shasum -a 256 -c "$pack/runtime/NODE-SHASUMS256.txt"
  )
  for cpu in x64 arm64; do
    darwin="node-$version-darwin-$cpu"
    win="node-$version-win-$cpu"
    mkdir "$pack/runtime/mac-$cpu" "$pack/runtime/win-$cpu"
    tar -xzf "$dist/$darwin.tar.gz" -C "$stage" "$darwin/bin/node" "$darwin/LICENSE"
    install -m 755 "$stage/$darwin/bin/node" "$pack/runtime/mac-$cpu/node"
    cp "$stage/$darwin/LICENSE" "$pack/runtime/mac-$cpu/LICENSE"
    unzip -p "$dist/$win.zip" "$win/node.exe" > "$pack/runtime/win-$cpu/node.exe"
    unzip -p "$dist/$win.zip" "$win/LICENSE" > "$pack/runtime/win-$cpu/LICENSE"
    test -s "$pack/runtime/win-$cpu/node.exe"
  done
else
  for cpu in x64 arm64; do
    mkdir "$pack/runtime/mac-$cpu" "$pack/runtime/win-$cpu"
    install -m 755 "$dist/mac-$cpu/node" "$pack/runtime/mac-$cpu/node"
    cp "$dist/mac-$cpu/LICENSE" "$pack/runtime/mac-$cpu/"
    cp "$dist/win-$cpu/node.exe" "$dist/win-$cpu/LICENSE" "$pack/runtime/win-$cpu/"
  done
fi

cp "$src/"{README.md,config-mau.json} "$pack/"
for batch in Cai-dat-Windows.cmd Kiem-tra-Windows.cmd; do
  awk '{printf "%s\r\n", $0}' "$src/$batch" > "$pack/$batch"
done
install -m 755 "$src/Cai-dat-macOS.command" "$src/Kiem-tra-macOS.command" "$pack/"
cp "$src/"{connector.mjs,setup.mjs,printer.mjs,discovery.mjs,enrollment.mjs} "$pack/app/connector-zebra/"
cp "$build/HTMart.ZebraUsb.exe" "$build/HTMart.ZebraUsb.exe.config" "$pack/app/connector-zebra/bin/"
cp "$root/poc/"{site-device-setup.mjs,ket-noi-in-kho.mjs,zt411-usb.mjs} "$pack/app/poc/"
(
  cd "$stage"
  ditto -c -k --norsrc --noextattr --keepParent HTMart-Zebra-Connector "$output"
)
