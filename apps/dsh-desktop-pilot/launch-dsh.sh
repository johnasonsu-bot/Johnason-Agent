#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
HERE="$PWD"
PILOT_NODE="${DSH_PILOT_NODE:-$(command -v node || true)}"
PILOT_CLI="${DSH_CLI:-$HERE/../dsh-agent/src/cli.mjs}"
if [ -f "$HERE/runtime.json" ]; then
  if [ -z "${DSH_PILOT_NODE:-}" ]; then PILOT_NODE="$(/usr/bin/plutil -extract node raw "$HERE/runtime.json")"; fi
  if [ -z "${DSH_CLI:-}" ]; then PILOT_CLI="$(/usr/bin/plutil -extract cli raw "$HERE/runtime.json")"; fi
fi
if [ ! -x "$PILOT_NODE" ] || [ ! -f "$PILOT_CLI" ]; then
  echo '找不到配套 DSH 运行时。请设置 DSH_PILOT_NODE 与 DSH_CLI；不会回退到旧工作树。' >&2; exit 1
fi
STATE_PARENT="$HOME/Library/Application Support/DSH Pilot Sessions"
mkdir -p "$STATE_PARENT"
DATA="$(mktemp -d "$STATE_PARENT/session.XXXXXX")"
mkdir -p "$DATA/workspace" "$DATA/desktop-pilot-mailbox"
if [ -d "$HERE/DSH Pilot.app" ]; then
  /usr/bin/open -n "$HERE/DSH Pilot.app" --args --mailbox "$DATA/desktop-pilot-mailbox"
fi
printf '%s\n' "已创建独立测试会话：$DATA" '模型凭据需在本次独立会话中自行配置。退出服务请按 Ctrl-C。'
exec "$PILOT_NODE" "$HERE/launch-session.mjs" "$PILOT_CLI" "$DATA" "${DSH_PILOT_PORT:-3107}"
