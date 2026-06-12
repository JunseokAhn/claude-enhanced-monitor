#!/usr/bin/env bash
# Claude Code Stop 훅: ① 로컬 알림(클릭→세션 포커스) ② Discord 리스트 누적
# stdin: JSON { session_id, cwd, transcript_path, ... }

HOOKS_DIR="$HOME/.claude/hooks"
input="$(cat)"

# --- cwd / 프로젝트 / 브랜치 ---
cwd="$(printf '%s' "$input" | /usr/bin/python3 -c 'import sys,json
try: print(json.load(sys.stdin).get("cwd",""))
except: pass' 2>/dev/null)"
[ -z "$cwd" ] && cwd="$PWD"
project="$(basename "$cwd")"
branch="$(git -C "$cwd" branch --show-current 2>/dev/null)"
when="$(date +%H:%M)"

# --- 터미널 종류 판별 (TERM_PROGRAM이 비어도 폴백으로 식별) ---
if [ "$TERM_PROGRAM" = "iTerm.app" ] || [ -n "$ITERM_SESSION_ID" ]; then
  term="iTerm2"
elif [ "$TERM_PROGRAM" = "vscode" ]; then
  term="VS Code"
elif [ "$TERMINAL_EMULATOR" = "JetBrains-JediTerm" ] || [ "$__CFBundleIdentifier" = "com.jetbrains.intellij" ]; then
  term="IntelliJ"
elif [ "$TERM_PROGRAM" = "Apple_Terminal" ]; then
  term="Terminal"
else
  term="${TERM_PROGRAM:-terminal}"
fi

title="✅ ${project}${branch:+ · ${branch}}"
msg="${term} 세션 완료 · ${when}"

# --- ① 로컬 알림 (터미널별 클릭 동작) ---
if command -v terminal-notifier >/dev/null 2>&1; then
  case "$term" in
    iTerm2)
      guid="${ITERM_SESSION_ID##*:}"
      terminal-notifier -title "$title" -message "$msg" -sound default \
        -group "$cwd" -execute "$HOOKS_DIR/focus-iterm.sh $guid"
      ;;
    "VS Code")
      terminal-notifier -title "$title" -message "$msg" -sound default \
        -group "$cwd" -activate "com.microsoft.VSCode"
      ;;
    IntelliJ)
      # JediTerm 탭은 외부에서 지목 불가 → IDE 앱만 앞으로
      terminal-notifier -title "$title" -message "$msg" -sound default \
        -group "$cwd" -activate "com.jetbrains.intellij"
      ;;
    Terminal)
      terminal-notifier -title "$title" -message "$msg" -sound default \
        -group "$cwd" -activate "com.apple.Terminal"
      ;;
    *)
      terminal-notifier -title "$title" -message "$msg" -sound default -group "$cwd"
      ;;
  esac
fi

# --- ② Discord 리스트 ---
hook_file="$HOME/.claude/discord-webhook.txt"
if [ -f "$hook_file" ]; then
  url="$(tr -d '[:space:]' < "$hook_file")"
  content="✅ **${project}**${branch:+ · \`${branch}\`} · _${term}_ · ${when}"
  payload="$(/usr/bin/python3 -c 'import json,sys; print(json.dumps({"content": sys.argv[1]}))' "$content")"
  curl -s -X POST -H 'Content-Type: application/json' -d "$payload" "$url" >/dev/null 2>&1
fi

exit 0
