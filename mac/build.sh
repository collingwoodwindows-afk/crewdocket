#!/bin/zsh
# Builds "CrewDocket Listener.app" on this Mac and installs it in /Applications.
#   ./build.sh            build + install + open
set -e
cd "$(dirname "$0")"
swift build -c release
APP="build/CrewDocket Listener.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp .build/release/CrewDocketListener "$APP/Contents/MacOS/CrewDocketListener"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>CrewDocket Listener</string>
  <key>CFBundleDisplayName</key><string>CrewDocket Listener</string>
  <key>CFBundleIdentifier</key><string>com.crewdocket.listener</string>
  <key>CFBundleExecutable</key><string>CrewDocketListener</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSContactsUsageDescription</key><string>Shows customers by name instead of phone number.</string>
</dict></plist>
PLIST
# App icon from the CrewDocket logo.
ICON=../desktop/build/icon.png
if [ -f "$ICON" ]; then
  SET=build/AppIcon.iconset; rm -rf $SET; mkdir -p $SET
  for s in 16 32 128 256 512; do
    sips -z $s $s "$ICON" --out $SET/icon_${s}x${s}.png >/dev/null
    sips -z $((s*2)) $((s*2)) "$ICON" --out $SET/icon_${s}x${s}@2x.png >/dev/null
  done
  iconutil -c icns $SET -o "$APP/Contents/Resources/AppIcon.icns"
fi
# A stable identity keeps Full Disk Access across rebuilds (an ad-hoc "-" signature
# changes with every build, and macOS then quietly refuses the new copy).
SIGN=$(security find-identity -p codesigning 2>/dev/null | awk '/"CrewDocket Local Signing"/{print $2; exit}')
codesign --force --deep -s "${SIGN:--}" --identifier com.crewdocket.listener "$APP"
pkill -f "CrewDocket Listener.app/Contents/MacOS" || true
rm -rf "/Applications/CrewDocket Listener.app"
ditto "$APP" "/Applications/CrewDocket Listener.app"
open "/Applications/CrewDocket Listener.app" || launchctl asuser "$(id -u)" /usr/bin/open "/Applications/CrewDocket Listener.app" || true
echo "Installed /Applications/CrewDocket Listener.app"
