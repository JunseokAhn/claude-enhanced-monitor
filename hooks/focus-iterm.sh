#!/usr/bin/env bash
# iTerm2 세션을 GUID로 정확히 찾아 그 탭/창을 포커스
# usage: focus-iterm.sh <session-guid>
guid="$1"
[ -z "$guid" ] && exit 0

osascript <<EOF
tell application "iTerm2"
  activate
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if (id of s) is "$guid" then
          select t
          select s
          return
        end if
      end repeat
    end repeat
  end repeat
end tell
EOF
