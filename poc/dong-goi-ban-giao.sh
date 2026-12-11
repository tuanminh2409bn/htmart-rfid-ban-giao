#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  printf '%s\n' 'Cách dùng: bash poc/dong-goi-ban-giao.sh <web-đã-build-standalone> <thư-mục-đích-mới> [APK-đã-xác-minh]' >&2
  exit 1
fi

rfid_web_build=$(cd "$1" && pwd)
rfid_destination="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
rfid_repo=$(cd "$(dirname "$0")/.." && pwd)
if [ "$#" -eq 3 ]; then
  rfid_apk_path="$(cd "$(dirname "$3")" && pwd)/$(basename "$3")"
else
  rfid_signed_dir="$rfid_repo/poc/tc22r-devone-20261203"
  rfid_apk_path="$rfid_signed_dir/htmart-tc22r-0.3.0-rc2-devone.apk"
  (cd "$rfid_signed_dir" && awk -v apk="./$(basename "$rfid_apk_path")" '$2 == apk { print }' SHA256SUMS | shasum -a 256 -c -)
fi
test -f "$rfid_apk_path"
[[ "$rfid_apk_path" == *.apk ]]
rfid_target=$(node -p 'process.platform + "-" + process.arch')
test "$rfid_target" = darwin-arm64
test -f "$rfid_web_build/.next/standalone/server.js"
test -d "$rfid_web_build/.next/static"
test ! -e "$rfid_destination"
rfid_stage=$(mktemp -d "$(dirname "$rfid_destination")/.htmart-ban-giao.XXXXXX")
trap 'rm -rf "$rfid_stage"' EXIT
mkdir -p "$rfid_stage/out" "$rfid_stage/source/"{poc,cloud,web,docs,tests} "$rfid_stage/runtime/htmart-rfid/poc"
cd "$rfid_repo"
cp poc/*.mjs poc/dong-goi-ban-giao.sh "$rfid_stage/source/poc/"
cp poc/{f03-ton-dau-ky-mau.csv,fx9600-iot-https-lot-01.json,fx9600-lot-01-readback.json,fx9600-live-lot-01.json,fx9600-live-ngat-lot-01.json,fx9600-live-khoi-phuc-lot-01.json,tc22r-android-lot-01.json,tc22r-kiem-ke-u10-20261127.json,tc22r-lot-01-pairs.json,zt411-lot-01.tsv,zt411-test3-20261127.json,zt411-u7-sample-20261130.json,zt411-worker-20261127.json} "$rfid_stage/source/poc/"
mkdir "$rfid_stage/source/poc/tc22r-android"
cp -R poc/tc22r-android/{README.md,build.gradle,settings.gradle,gradle.properties,src,tests} "$rfid_stage/source/poc/tc22r-android/"
cp cloud/{Dockerfile,cloudbuild.yaml,device-registry.sql,firebase.json,package-lock.json,package.json,schema.sql} cloud/*.mjs "$rfid_stage/source/cloud/"
cp -R tests/fixtures "$rfid_stage/source/tests/"
cp -R web/{next.config.ts,package.json,package-lock.json,src,tests,tsconfig.json} "$rfid_stage/source/web/"
cp docs/{ban-giao-ha-noi,ban-cai-tham-chieu,f15-quan-tri,f15-cap-phep-ngoai-tuyen,tc22r-apk-phat-hanh,tc22r-xac-thuc-thiet-bi,in-tem-rfid,thuc-hanh-production-qr,control-point-test}.md docs/bg06-*.md "$rfid_stage/source/docs/"
cp poc/fx9600-ethernet.md "$rfid_stage/source/poc/"

node --input-type=module - "$rfid_stage/runtime/htmart-rfid/poc" <<'NODE'
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const target = process.argv[2];
const included = new Set();
function copyModule(file) {
  if (included.has(file)) return;
  included.add(file);
  const source = join('poc', file);
  const code = readFileSync(source, 'utf8');
  for (const match of code.matchAll(/(?:from\s+|import\(\s*|import\s+)["']\.\/([\w-]+\.mjs)["']/g)) {
    copyModule(match[1]);
  }
  copyFileSync(source, join(target, file));
}
for (const entry of ['ban-cai-tham-chieu.mjs', 'tai-khoan-thu.mjs', 'ket-noi-in-kho.mjs', 'fx9600-iot-https.mjs',
  'p33-thu.mjs']) copyModule(entry);
for (const fixture of ['zt411-test3-20261127.json', 'tc22r-lot-01-pairs.json']) {
  copyFileSync(join('poc', fixture), join(target, fixture));
}
NODE
mkdir -p "$rfid_stage/runtime/htmart-rfid/tests/fixtures"
cp tests/fixtures/{p33-mau,pos-p32-mau}.json "$rfid_stage/runtime/htmart-rfid/tests/fixtures/"
cp -R "$rfid_web_build/.next/standalone" "$rfid_stage/runtime/htmart-rfid/web"
cp -R "$rfid_web_build/.next/static" "$rfid_stage/runtime/htmart-rfid/web/.next/"
cp -R "$rfid_stage/source/docs" "$rfid_stage/runtime/htmart-rfid/"
cp poc/fx9600-ethernet.md "$rfid_stage/runtime/htmart-rfid/poc/"
cp -R "$rfid_stage/source/docs" "$rfid_stage/out/"
mkdir "$rfid_stage/out/poc"
cp poc/fx9600-ethernet.md "$rfid_stage/out/poc/"
export COPYFILE_DISABLE=1
tar --exclude=.DS_Store -C "$rfid_stage/runtime" -czf "$rfid_stage/out/htmart-rfid-darwin-arm64.tgz" htmart-rfid
tar --exclude=.DS_Store -C "$rfid_stage/source" -czf "$rfid_stage/out/htmart-rfid-source.tgz" cloud docs poc tests web
cp "$rfid_apk_path" "$rfid_stage/out/"
(cd "$rfid_stage/out" && shasum -a 256 -- *.tgz *.apk docs/*.md poc/*.md > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
mv "$rfid_stage/out" "$rfid_destination"
