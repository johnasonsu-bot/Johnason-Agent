#!/bin/bash
# Run against a built, pinned checkout. Never install into the desktop profile.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
if [[ $# != 1 || "$1" != /* || -e "$1" || -L "$1" ]]; then
  echo 'Usage: bash apps/dsh-agent/scripts/verify-pilot.sh NEW_ABSOLUTE_DIRECTORY' >&2
  exit 2
fi
out="$1"
mkdir "$out"
mkdir "$out/tmp"
export TMPDIR="$out/tmp"
export DSH_PILOT_NODE="$(command -v node)"
node apps/dsh-agent/scripts/check-platform.mjs
node apps/dsh-agent/src/cli.mjs doctor
tests=(
  profile-pnpm desktop-pilot-integration launch-config plugin-registry profile
  platform-contract platform-runtime native-runner-source native-runner-exit
  plugin-isolation community-dependencies local-model-panel local-model-tools
  local-plugin-panel ecosystem credentials-plugin vault-store vault-ui
)
files=()
for name in "${tests[@]}"; do files+=("apps/dsh-agent/tests/$name.test.mjs"); done
node --test --test-concurrency=3 "${files[@]}" | tee "$out/agent-tests.log"
pilot=apps/dsh-desktop-pilot
bash "$pilot/build.sh" "$out/native"
node "$pilot/HostProbe.mjs" --evidence-dir "$out/host"

# Stage only the two ad-hoc signed test applications and the public plugin.
# No test profiles, access URLs, host mailboxes or machine-bound launchers.
dist="$out/DSH-Desktop-Pilot"
mkdir -p "$dist/plugin"
for name in 'DSH Pilot' 'DSH Fixture'; do
  ditto "$out/native/$name.app" "$dist/$name.app"
  codesign --verify --strict "$dist/$name.app"
done
node --input-type=module - "$pilot" "$dist/plugin" <<'NODE'
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const [src, dest] = process.argv.slice(2);
const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@johnason/dsh-desktop-pilot');
assert.equal(pkg.version, '0.2.0');
assert.deepEqual([...pkg.files].sort(), ['contracts.mjs', 'cordis.patch.yml', 'desktop-pilot-plugin.mjs', 'index.mjs', 'mailbox.mjs']);
for (const file of ['package.json', ...pkg.files]) copyFileSync(join(src, file), join(dest, file));
NODE
cd "$out"
ditto -c -k --keepParent DSH-Desktop-Pilot DSH-Desktop-Pilot.zip
unzip -tq DSH-Desktop-Pilot.zip
shasum -a 256 DSH-Desktop-Pilot.zip > DSH-Desktop-Pilot.zip.sha256
shasum -a 256 -c DSH-Desktop-Pilot.zip.sha256
