#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
HERE="$PWD"
PILOT_NODE="${DSH_PILOT_NODE:-$(command -v node || true)}"
if [ -z "$PILOT_NODE" ] || [ ! -x "$PILOT_NODE" ]; then
  echo '请设置 DSH_PILOT_NODE 为 DSH 所用的 Node 可执行文件。' >&2; exit 1
fi
"$PILOT_NODE" -e 'const [a,b,c]=process.versions.node.split(".").map(Number); if(a<24 || (a===24 && (b<22 || (b===22 && c<3)))) { console.error("Node 24.22.3 或更高版本是构筑前提"); process.exit(1) }'
if [ "$#" -gt 1 ]; then echo '用法：build.sh [新的绝对输出目录]' >&2; exit 1; fi
if [ "$#" -eq 1 ]; then
  case "$1" in /*) ;; *) echo '输出目录必须为绝对路径' >&2; exit 1;; esac
  if [ -e "$1" ] || [ -L "$1" ]; then echo '输出目录已存在，拒绝覆盖；请使用新目录。' >&2; exit 1; fi
  mkdir -p "$1"; OUT="$1"
else
  mkdir -p build
  OUT="$(mktemp -d "$HERE/build/pilot-0.2.0.XXXXXX")"
fi
mkdir -p "$OUT/cache" "$OUT/tmp"
export CLANG_MODULE_CACHE_PATH="$OUT/cache"
export TMPDIR="$OUT/tmp"
target="$(uname -m)-apple-macos15.2"
xcrun swiftc -target "$target" -swift-version 5 -module-cache-path "$OUT/cache" Gate.swift Mailbox.swift ObservationQueue.swift GateCheck.swift -o "$OUT/gate-check" 2>&1 | tee "$OUT/gate-build.log"
"$OUT/gate-check" | tee "$OUT/gate-test.log"
"$PILOT_NODE" --test Bridge.test.mjs Launcher.test.mjs 2>&1 | tee "$OUT/bridge-test.log"
sources=()
for file in ./*.swift; do
  if [ "$(basename "$file")" != 'GateCheck.swift' ]; then sources+=("$file"); fi
done
xcrun swiftc -target "$target" -swift-version 5 -module-cache-path "$OUT/cache" -framework AppKit -framework ApplicationServices -framework ScreenCaptureKit "${sources[@]}" -o "$OUT/DSHNativePilot" 2>&1 | tee "$OUT/native-build.log"
for name in "DSH Pilot" "DSH Fixture"; do
  bundle="$OUT/$name.app"; dir="$bundle/Contents"
  mkdir -p "$dir/MacOS"
  cp "$OUT/DSHNativePilot" "$dir/MacOS/"
  id=com.johnason.dsh.nativepilot
  if [ "$name" = "DSH Fixture" ]; then id="$id.fixture"; fi
  cat >"$dir/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleExecutable</key><string>DSHNativePilot</string>
<key>CFBundleName</key><string>$name</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.2.0</string>
<key>CFBundleVersion</key><string>2</string>
<key>LSMinimumSystemVersion</key><string>15.2</string>
</dict></plist>
PLIST
  plutil -lint "$dir/Info.plist"
  codesign --sign - "$bundle"
  codesign --verify --strict "$bundle"
done
"$PILOT_NODE" --input-type=module - "$HERE" "$OUT" <<'NODE'
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const [root, out] = process.argv.slice(2);
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const sources = readdirSync(root).filter(name => /\.(swift|mjs|sh|yml|json)$/.test(name) && statSync(join(root, name)).isFile()).sort().map(name => ({ name, sha256: sha(join(root,name)) }));
const artifacts = ['DSH Pilot.app', 'DSH Fixture.app'].map(name => ({ name, binarySha256: sha(join(out,name,'Contents/MacOS/DSHNativePilot')) }));
writeFileSync(join(out, 'build-receipt.json'), JSON.stringify({ status: 'passed', version: '0.2.0', builtAt: new Date().toISOString(), node: process.versions.node, minimumMacOS: '15.2', sourceRoot: root, output: out, sources, artifacts, signing: 'ad-hoc; not notarized', guiAXVerified: false, temporaryOutputsRetained: true }, null, 2)+'\n', { mode: 0o600, flag: 'wx' });
console.log('构筑完成：'+out);
NODE
