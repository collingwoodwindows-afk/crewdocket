#!/bin/sh
# Runs as root every 30 seconds (LaunchDaemon com.crewdocket.lidawake).
# Plugged in: the Mac stays awake with the lid closed, so the listener keeps
# reading Messages. On battery: normal sleep, so it never runs hot in a bag.
if /usr/bin/pmset -g ps | /usr/bin/grep -q "AC Power"; then want=1; else want=0; fi
have=$(/usr/bin/pmset -g | /usr/bin/awk '/SleepDisabled/ {print $2}')
have=${have:-0}   # pmset leaves the line out when sleep is allowed
[ "$have" = "$want" ] || /usr/bin/pmset -a disablesleep "$want"
