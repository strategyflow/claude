#!/bin/bash
# Keeps the agents running on this Mac: starts them at login, restarts them if they stop, and stops the Mac from
# sleeping while they run (on power; a closed laptop lid still sleeps unless an external display is connected).
#   ./scripts/install-mac.sh            install and start
#   ./scripts/install-mac.sh uninstall  stop and remove
set -euo pipefail

LABEL="com.strategyflow.agents"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DIR="$(cd "$(dirname "$0")/.." && pwd)"

if [[ "${1:-}" == "uninstall" ]]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Stopped and removed. Your data in $DIR/.aoa is kept."
  exit 0
fi

BUN="$(command -v bun || true)"
[[ -z "$BUN" && -x "$HOME/.bun/bin/bun" ]] && BUN="$HOME/.bun/bin/bun"
if [[ -z "$BUN" ]]; then echo "Bun isn't installed. Run: curl -fsSL https://bun.sh/install | bash"; exit 1; fi
if [[ ! -f "$DIR/.env" ]]; then echo "No .env yet. Run: cp .env.example .env, then fill it in."; exit 1; fi
[[ -d "$DIR/node_modules" ]] || (cd "$DIR" && "$BUN" install)

mkdir -p "$DIR/.aoa/logs" "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string><string>-is</string>
    <string>$BUN</string><string>src/main.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$HOME/.bun/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$DIR/.aoa/logs/agents.log</string>
  <key>StandardErrorPath</key><string>$DIR/.aoa/logs/agents.log</string>
</dict></plist>
EOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 3
echo "Agents are running and will start again at every login."
echo "Dashboard: http://127.0.0.1:${DASHBOARD_PORT:-4777}"
echo "Log: $DIR/.aoa/logs/agents.log"
tail -n 12 "$DIR/.aoa/logs/agents.log" 2>/dev/null || true
