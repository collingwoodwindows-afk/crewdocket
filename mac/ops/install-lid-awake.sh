#!/bin/sh
# One-time install (asks for your Mac password):
#   sudo sh ~/crewdocket/mac/ops/install-lid-awake.sh
# Undo it any time:
#   sudo sh ~/crewdocket/mac/ops/install-lid-awake.sh --remove
set -e
DIR="/Library/Application Support/CrewDocket"
PLIST="/Library/LaunchDaemons/com.crewdocket.lidawake.plist"
if [ "$(id -u)" != "0" ]; then echo "Run it with sudo: sudo sh $0 $*"; exit 1; fi
if [ "$1" = "--remove" ]; then
  launchctl bootout system "$PLIST" 2>/dev/null || true
  rm -f "$PLIST" "$DIR/lid-awake.sh"
  pmset -a disablesleep 0
  echo "Removed. The Mac sleeps normally when the lid closes."
  exit 0
fi
mkdir -p "$DIR"
cp "$(dirname "$0")/lid-awake.sh" "$DIR/lid-awake.sh"
chown root:wheel "$DIR/lid-awake.sh"; chmod 755 "$DIR/lid-awake.sh"
cat > "$PLIST" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.crewdocket.lidawake</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>/Library/Application Support/CrewDocket/lid-awake.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>30</integer>
</dict></plist>
XML
chown root:wheel "$PLIST"; chmod 644 "$PLIST"
launchctl bootout system "$PLIST" 2>/dev/null || true
launchctl bootstrap system "$PLIST"
sleep 2
echo "Installed. Plugged in: stays awake with the lid closed. On battery: sleeps as usual."
pmset -g | grep -i sleepdisabled || true
