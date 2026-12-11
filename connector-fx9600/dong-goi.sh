#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 && $# != 3 ]]; then
  echo "Dùng dong-goi.sh <thư mục runtime của bộ cài Zebra 1.1.0> <đường dẫn ZIP tuyệt đối> [cấu hình bàn]" >&2
  exit 1
fi
runtime="$(cd "$1" && pwd)"
output="$2"
[[ "$output" = /* && "$output" = *.zip && ! -e "$output" ]]

src="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$src")"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
pack="$stage/HTMart-FX9600-Connector"
mkdir -p "$pack/app/connector-fx9600" "$pack/app/poc" "$pack/runtime"

for cpu in x64 arm64; do
  for platform in mac win; do
    target="$platform-$cpu"
    bin=node
    [[ "$platform" == mac ]] || bin=node.exe
    mkdir "$pack/runtime/$target"
    install -m 755 "$runtime/$target/$bin" "$pack/runtime/$target/$bin"
    cp "$runtime/$target/LICENSE" "$pack/runtime/$target/"
  done
done
cp "$src/"{README.md,fx9600-kich-hoat-mau.json} "$pack/"
for batch in Cai-dat-Windows.cmd Kiem-tra-Windows.cmd; do
  awk '{printf "%s\r\n", $0}' "$src/$batch" > "$pack/$batch"
done
install -m 755 "$src/Cai-dat-macOS.command" "$src/Kiem-tra-macOS.command" "$pack/"
cp "$src/"{setup.mjs,enrollment.mjs,discovery.mjs} "$pack/app/connector-fx9600/"
cp "$root/poc/"{site-device-setup.mjs,kiem-dong-goi-web.mjs,kiem-dong-goi.mjs,fx9600-llrp.mjs,fx9600-live.mjs,fx9600-report.mjs,phat-lai-fx9600.mjs,nhap-kho.mjs,doi-chieu-epc.mjs} "$pack/app/poc/"
if [[ $# == 3 ]]; then
  node --input-type=module - "$src/setup.mjs" "$3" "$pack" <<'NODE'
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [library, file, target] = process.argv.slice(2);
const { docCauHinh } = await import(pathToFileURL(library));
const { config, pem } = await docCauHinh(file);
config.reader.caFile = 'fx9600.pem';
await writeFile(join(target, config.reader.caFile), pem);
await writeFile(join(target, 'fx9600-kich-hoat.json'), JSON.stringify(config, null, 2) + '\n');
const usb = { ...config, reader: { ...config.reader, transport: 'usb', host: '169.254.10.1' } };
await writeFile(join(target, 'fx9600-kich-hoat-usb.json'), JSON.stringify(usb, null, 2) + '\n');
NODE
fi
(
  cd "$stage"
  ditto -c -k --norsrc --noextattr --keepParent HTMart-FX9600-Connector "$output"
)
