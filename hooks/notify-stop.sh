#!/usr/bin/env bash
# Claude Code 알림 훅 (Stop + Notification 공용)
#   usage: notify-stop.sh [done|waiting]
#   stdin: JSON { session_id, cwd, message, transcript_path, ... }
#   ① 로컬 알림(macOS: 클릭→세션 포커스 / WSL: Windows 토스트)  ② Discord 리스트 누적

MODE="${1:-done}"
HOOKS_DIR="$HOME/.claude/hooks"
input="$(cat)"
PY="$(command -v python3 || echo /usr/bin/python3)"

# WSL 이면 커널 문자열에 microsoft 가 들어 있다 → 알림을 Windows 토스트로 띄운다
IS_WSL=0
grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null && IS_WSL=1

read_json() {
  printf '%s' "$input" | "$PY" -c "import sys,json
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

# 세션별 "턴 종료(응답완료)" 마커 — 유휴 입력대기가 응답완료 직후의 중복인지 판별
mkey="$(printf '%s' "${session:-$cwd}" | tr -c 'A-Za-z0-9._-' '_')"
donemark="${TMPDIR:-/tmp}/claude-notif-${mkey}.done"

# (디버그) ~/.claude/notify-debug 파일이 있으면 시각·MODE·note 기록 — 실제 훅 메시지 관찰용
[ -f "$HOME/.claude/notify-debug" ] && \
  printf '%s\t%s\t%s\n' "$(date +%H:%M:%S)" "$MODE" "$note" >> "$HOME/.claude/notify-debug.log"

# 새 프롬프트 제출(UserPromptSubmit) → 새 턴 시작 → 마커만 제거하고 종료
if [ "$MODE" = "reset" ]; then
  rm -f "$donemark" 2>/dev/null
  exit 0
fi

# --- 터미널 종류 판별 (TERM_PROGRAM이 비어도 폴백으로 식별) ---
if [ "$TERM_PROGRAM" = "iTerm.app" ] || [ -n "$ITERM_SESSION_ID" ]; then
  term="iTerm2"
elif [ "$TERM_PROGRAM" = "vscode" ]; then
  term="VS Code"
elif [ "$TERMINAL_EMULATOR" = "JetBrains-JediTerm" ] || [ "$__CFBundleIdentifier" = "com.jetbrains.intellij" ]; then
  term="IntelliJ"
elif [ "$TERM_PROGRAM" = "Apple_Terminal" ]; then
  term="Terminal"
elif [ -n "$WT_SESSION" ]; then
  term="Windows Terminal"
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
  waiting)
    # "…permission to use <Tool>" 처럼 도구명이 있으면 = 실제 도구 권한 게이트
    tool="$(printf '%s' "$note" | sed -n 's/.*[Pp]ermission to use \([A-Za-z0-9_.-]\{1,\}\).*/\1/p')"
    if [ -n "$tool" ]; then
      icon="🔐"; state="권한 필요"; snd="Funk"; wsnd="Reminder"; detail="권한: ${tool}"; kind="action"
    elif printf '%s' "$note" | grep -qiE 'permission|권한|승인|approve'; then
      # 도구명 없는 "needs your permission" = AskUserQuestion(질문/선택 박스) → 턴 열림, 항상 알림
      icon="❓"; state="질문/선택"; snd="Ping"; wsnd="IM"; detail=""; kind="action"
    elif [ -f "$donemark" ]; then
      # 유휴 입력대기 + 직전 응답완료 마커 = 턴이 이미 끝난 뒤의 유휴 → 중복 → 억제
      exit 0
    else
      # 마커 없음 = 턴이 열린 채 그 외 대기 → 알림 유지
      icon="💬"; state="입력 대기"; snd="default"; wsnd="Mail"; detail=""; kind="action"
    fi
    ;;
  *)  # done (응답 완료)
    icon="✅"; state="응답 완료"; snd="Glass"; wsnd="Default"; detail=""; kind="done"
    : > "$donemark"   # 턴 종료 마커 — 이후 유휴 입력대기를 중복으로 판정
    ;;
esac

branch="${branch#worktree-}"                   # 표시용: worktree- 접두 제거
title="${icon} ${ident} · ${state}"            # 세션이름(또는 레포) · 상태
subtitle="${branch}"                           # 브랜치 (있으면)
[ -n "$detail" ] && msg="${detail} · ${when}" || msg="${when}"
# 세션마다 알림 슬롯 1개 — waiting/done 이 같은 슬롯을 공유해 최신 상태만 남김
# (한 세션에서 완료·대기가 동시에 쌓이지 않도록). 멀티세션은 session_id 로 여전히 분리.
group="${session:-$cwd}"

# --- ①-WSL 로컬 알림: powershell.exe 로 Windows 토스트 ---
# 같은 세션 키(tag)로 덮어써 세션당 알림 하나만 남긴다. 확인 필요는 닫을 때까지 남는 reminder 토스트.
# powershell.exe 는 뜨는 데 1초 가까이 걸려 훅이 Claude 를 붙잡지 않도록 백그라운드로 보낸다.
# 클릭해도 터미널로 돌아가지는 않는다 — Windows Terminal 은 바깥에서 특정 탭을 지목할 방법이 없다.
if [ "$IS_WSL" = 1 ]; then
  ps="$(command -v powershell.exe || echo /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe)"
  ps1="$HOOKS_DIR/notify-toast.ps1"
  if [ -x "$ps" ] && [ -f "$ps1" ]; then
    [ "$kind" = "done" ] && persist=false || persist=true
    payload="$("$PY" -c 'import json,sys,base64
t,st,m,snd,tag,per=sys.argv[1:]
d={"title":t,"subtitle":st,"message":m,"sound":snd,"tag":tag,"persist":per=="true"}
print(base64.b64encode(json.dumps(d,ensure_ascii=False).encode()).decode())' \
      "$title" "$subtitle" "$msg" "$wsnd" "$mkey" "$persist")"
    winps1="$(wslpath -w "$ps1")"
    # Windows 프로그램은 WSL 경로(UNC)에서 시작하면 경고를 내므로 C: 에서 띄운다
    ( cd /mnt/c 2>/dev/null; "$ps" -NoProfile -NonInteractive -ExecutionPolicy Bypass \
        -File "$winps1" "$payload" ) >/dev/null 2>&1 </dev/null &
  fi
fi

# --- ① 로컬 알림 (macOS, 터미널별 클릭 동작) ---
# macOS 알림 스타일(배너=잠깐/알림=계속 유지)은 앱(번들ID) 단위 설정이라, 유형별로 다른
# 스타일을 주려면 notifier 자체를 분리해야 한다. ~/Applications 의 terminal-notifier 복제본 2개:
#   Claude 확인 필요.app → 권한/질문/입력대기 = 시스템 설정에서 '알림'으로 지정
#   Claude 응답 완료.app → 응답 완료          = 시스템 설정에서 '배너'로 지정
# 복제본은 install.sh 가 만든다(번들ID 만 서로 다르게). 앱 이름을 바꾸려면 양쪽을 같이 고칠 것.
# 둘 중 하나라도 없으면 기존 terminal-notifier 하나로 폴백(= 스타일 구분 없음).
[ "$IS_WSL" = 1 ] && tn_skip=1
TN_ACTION="$HOME/Applications/Claude 확인 필요.app/Contents/MacOS/terminal-notifier"
TN_DONE="$HOME/Applications/Claude 응답 완료.app/Contents/MacOS/terminal-notifier"
if [ -n "$tn_skip" ]; then
  tn=""
elif [ -x "$TN_ACTION" ] && [ -x "$TN_DONE" ]; then
  if [ "$kind" = "done" ]; then tn="$TN_DONE"; else tn="$TN_ACTION"; fi
elif command -v terminal-notifier >/dev/null 2>&1; then
  tn="$(command -v terminal-notifier)"; TN_ACTION=""; TN_DONE=""
else
  tn=""
fi

if [ -n "$tn" ]; then
  # 같은 세션의 이전 알림(대기/완료)을 먼저 지우고 최신 상태 하나만 게시
  # (-group 자동 대체가 최신 macOS 에서 화면에 남은 Alert 를 못 지우는 경우 대비)
  # 알림은 앱별로 관리되므로 두 notifier 모두에서 지워야 유형이 바뀔 때 이전 것이 안 남는다
  for tn_rm in "$TN_ACTION" "$TN_DONE" "$tn"; do
    [ -n "$tn_rm" ] && [ -x "$tn_rm" ] && "$tn_rm" -remove "$group" >/dev/null 2>&1
  done

  # 공통 인자 조립 후 터미널별 클릭 동작만 덧붙임
  tn_args=(-title "$title" -subtitle "$subtitle" -message "$msg" -sound "$snd" -group "$group")
  case "$term" in
    iTerm2)
      guid="${ITERM_SESSION_ID##*:}"
      tn_args+=(-execute "$HOOKS_DIR/focus-iterm.sh $guid")
      ;;
    "VS Code") tn_args+=(-activate "com.microsoft.VSCode") ;;
    IntelliJ)  tn_args+=(-activate "com.jetbrains.intellij") ;;  # JediTerm 탭 지목 불가 → IDE 앞으로
    Terminal)  tn_args+=(-activate "com.apple.Terminal") ;;
  esac
  "$tn" "${tn_args[@]}"
fi

# --- ② Discord 리스트 ---
hook_file="$HOME/.claude/discord-webhook.txt"
if [ -f "$hook_file" ]; then
  url="$(tr -d '[:space:]' < "$hook_file")"
  extra=""
  [ "$MODE" = "waiting" ] && [ -n "$note" ] && extra=" — ${note}"
  content="${icon} **${ident}**${branch:+ · \`${branch}\`} · ${state} · ${when}${extra}"
  payload="$("$PY" -c 'import json,sys; print(json.dumps({"content": sys.argv[1]}))' "$content")"
  curl -s -X POST -H 'Content-Type: application/json' -d "$payload" "$url" >/dev/null 2>&1
fi

exit 0
