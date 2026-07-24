#!/usr/bin/env bash
# Claude Code 알림 훅 (Stop + Notification 공용)
#   usage: notify-stop.sh [done|waiting]
#   stdin: JSON { session_id, cwd, message, transcript_path, ... }
#   ① 로컬 알림(클릭→세션 포커스)  ② Discord 리스트 누적

MODE="${1:-done}"
HOOKS_DIR="$HOME/.claude/hooks"
input="$(cat)"

read_json() {
  printf '%s' "$input" | /usr/bin/python3 -c "import sys,json
try: print(json.load(sys.stdin).get('$1',''))
except: pass" 2>/dev/null
}

cwd="$(read_json cwd)";        [ -z "$cwd" ] && cwd="$PWD"
session="$(read_json session_id)"
note="$(read_json message)"
# 레포명: 워크트리 안에서도 실제 레포 폴더명이 나오도록 .git 공통 디렉토리의 부모를 사용
# (워크트리는 cwd basename 이 워크트리 폴더명이라 레포명이 아님)
gitcommon="$(git -C "$cwd" rev-parse --git-common-dir 2>/dev/null)"
if [ -n "$gitcommon" ]; then
  case "$gitcommon" in /*) : ;; *) gitcommon="$cwd/$gitcommon" ;; esac   # 상대경로면 절대화
  repo="$(basename "$(dirname "$gitcommon")")"
fi
[ -z "$repo" ] && repo="$(basename "$cwd")"   # git 밖이면 디렉토리명 폴백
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

# --- 표시 식별자: iTerm 세션이면 사용자가 붙인 세션 이름(예 "dropai-fe: 스킬개선"), 아니면 레포명 ---
ident="$repo"
if [ "$term" = "iTerm2" ] && [ -n "$ITERM_SESSION_ID" ]; then
  guid="${ITERM_SESSION_ID##*:}"
  q="tell application \"iTerm2\"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if (id of s) is \"$guid\" then return name of s
        end repeat
      end repeat
    end repeat
  end tell"
  if command -v gtimeout >/dev/null 2>&1; then
    sname="$(gtimeout 3 osascript -e "$q" 2>/dev/null)"
  else
    sname="$(osascript -e "$q" 2>/dev/null)"
  fi
  [ -n "$sname" ] && ident="$sname"   # 조회 실패(권한 미허용 등)면 레포명 유지
fi

# --- 모드별 라벨 ---
case "$MODE" in
  waiting) icon="⏳"; state="${note:-입력/권한 대기}" ;;
  *)       icon="✅"; state="세션 완료" ;;
esac

title="${icon} ${ident}${branch:+ · ${branch}}"
msg="${state} · ${term} · ${when}"
# 세션마다 알림 슬롯 1개 — waiting/done 이 같은 슬롯을 공유해 최신 상태만 남김
# (한 세션에서 완료·대기가 동시에 쌓이지 않도록). 멀티세션은 session_id 로 여전히 분리.
group="${session:-$cwd}"

# --- ① 로컬 알림 (터미널별 클릭 동작) ---
if command -v terminal-notifier >/dev/null 2>&1; then
  # 같은 세션의 이전 알림(대기/완료)을 먼저 지우고 최신 상태 하나만 게시
  # (-group 자동 대체가 최신 macOS 에서 화면에 남은 Alert 를 못 지우는 경우 대비)
  terminal-notifier -remove "$group" >/dev/null 2>&1
  case "$term" in
    iTerm2)
      guid="${ITERM_SESSION_ID##*:}"
      terminal-notifier -title "$title" -message "$msg" -sound default \
        -group "$group" -execute "$HOOKS_DIR/focus-iterm.sh $guid"
      ;;
    "VS Code")
      terminal-notifier -title "$title" -message "$msg" -sound default \
        -group "$group" -activate "com.microsoft.VSCode"
      ;;
    IntelliJ)
      # JediTerm 탭은 외부에서 지목 불가 → IDE 앱만 앞으로
      terminal-notifier -title "$title" -message "$msg" -sound default \
        -group "$group" -activate "com.jetbrains.intellij"
      ;;
    Terminal)
      terminal-notifier -title "$title" -message "$msg" -sound default \
        -group "$group" -activate "com.apple.Terminal"
      ;;
    *)
      terminal-notifier -title "$title" -message "$msg" -sound default -group "$group"
      ;;
  esac
fi

# --- ② Discord 리스트 ---
hook_file="$HOME/.claude/discord-webhook.txt"
if [ -f "$hook_file" ]; then
  url="$(tr -d '[:space:]' < "$hook_file")"
  extra=""
  [ "$MODE" = "waiting" ] && [ -n "$note" ] && extra=" — ${note}"
  content="${icon} **${ident}**${branch:+ · \`${branch}\`} · _${term}_ · ${when}${extra}"
  payload="$(/usr/bin/python3 -c 'import json,sys; print(json.dumps({"content": sys.argv[1]}))' "$content")"
  curl -s -X POST -H 'Content-Type: application/json' -d "$payload" "$url" >/dev/null 2>&1
fi

exit 0
