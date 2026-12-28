#!/bin/sh
# After a test: which of its apps are still there, where they stand, and why the others are not.
#
#   apps/apple/scripts/post-mortem.sh <process ids>
for id in "$@"; do
  case $(ps -o comm= -p "$id") in
    *Contrail) echo "== $id is running. Its main thread:"; sample "$id" 1 2>/dev/null | sed -n '/Call graph/,/Thread_/p' | head -5; sample "$id" 1 2>/dev/null | sed -n '/com.apple.main-thread/,/^    [0-9]* Thread_/p' | cut -c1-170 | tail -25 ;;
  esac
done
# The system takes a moment to write these.
sleep 5
for report in "$HOME"/Library/Logs/DiagnosticReports/Contrail*.ips; do
  [ -e "$report" ] || continue
  echo "== $report"
  tail -n +2 "$report" | python3 -c '
import json, sys
report = json.load(sys.stdin)
print(report.get("exception"), report.get("termination", {}).get("indicator"), report.get("asi"), report.get("lastExceptionBacktrace") and "an exception was thrown")
thread = next((t for t in report["threads"] if t.get("triggered")), report["threads"][0])
print("queue:", thread.get("queue"))
for frame in (report.get("lastExceptionBacktrace") or []) [:14] + thread["frames"][:28]:
    image = report["usedImages"][frame["imageIndex"]].get("name", "?")
    print("  %-26s %s %s:%s" % (image, frame.get("symbol", hex(frame["imageOffset"])), frame.get("sourceFile", ""), frame.get("sourceLine", "")))
' || head -c 3000 "$report"
done
