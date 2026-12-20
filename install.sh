#!/usr/bin/env bash
# claude-enhanced-monitor 설치
#   ① statusline.js·알림 훅을 ~/.claude 아래에 복사
#   ② 알림 앱 복제본 2개 생성 (응답 완료=배너 / 확인 필요=알림 스타일 분리용)
#      WSL 에서는 앱 대신 powershell.exe 로 Windows 토스트를 띄우므로 그 실행 가능 여부만 확인
#   ③ ~/.claude/settings.json 에 statusLine·hooks 를 병합 (기존 설정 보존)
# 환경변수:
#   CLAUDE_HOME               설정 위치        (기본 ~/.claude)
#   NOTIFIER_APP_DIR          알림 앱 설치 위치 (기본 ~/Applications)
#   NOTIFIER_BUNDLE_PREFIX    복제본 번들ID 앞부분 (기본 com.claude-enhanced-monitor)
set -euo pipefail

for arg in "$@"; do
  case "$arg" in
    -h|--help) awk 'NR>1 && /^#/ { sub(/^# ?/, ""); print; next } NR>1 { exit }' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "모르는 옵션: $arg" >&2; exit 2 ;;
  esac
done

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOME_DIR="${CLAUDE_HOME:-$HOME/.claude}"
APP_DIR="${NOTIFIER_APP_DIR:-$HOME/Applications}"
BUNDLE_PREFIX="${NOTIFIER_BUNDLE_PREFIX:-com.claude-enhanced-monitor}"

# 알림 앱 이름은 notify-stop.sh 가 찾는 경로와 같아야 한다 — 바꾸려면 양쪽을 같이 고칠 것.
APP_DONE="Claude 응답 완료"
APP_ACTION="Claude 확인 필요"

IS_WSL=0
grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null && IS_WSL=1

warn() { printf '  ⚠ %s\n' "$1"; }
ok()   { printf '  ✓ %s\n' "$1"; }

# ── ① 파일 배치 ─────────────────────────────────────────────
# 복사한다. 심링크는 쓰지 않는다 — statusline.js 의 __dirname 이 레포를 가리켜
# 캐시·로그가 레포 폴더에 쌓이고, 레포를 옮기거나 지우면 상태줄과 알림이 통째로 죽는다.
install_file() { # install_file <src> <dst>
  local src="$1" dst="$2" rel="${2#"$HOME_DIR"/}"
  if [ -L "$dst" ]; then rm -f "$dst"          # 이전 버전이 걸어둔 심링크는 걷어낸다
  elif [ -f "$dst" ]; then
    cmp -s "$src" "$dst" && { ok "$rel (변경 없음)"; return; }
    cp -p "$dst" "$dst.bak-$STAMP"
    cp "$src" "$dst"; ok "$rel (갱신 — 이전 파일은 .bak-$STAMP)"; return
  fi
  cp "$src" "$dst"; ok "$rel"
}

STAMP="$(date +%Y%m%d%H%M%S)"
mkdir -p "$HOME_DIR/statusline" "$HOME_DIR/hooks"

echo "상태줄 → $HOME_DIR/statusline"
install_file "$SRC/statusline/statusline.js" "$HOME_DIR/statusline/statusline.js"

echo "알림 훅 → $HOME_DIR/hooks"
for f in "$SRC"/hooks/*.sh; do
  install_file "$f" "$HOME_DIR/hooks/$(basename "$f")"
done
[ "$IS_WSL" = 1 ] && install_file "$SRC/hooks/notify-toast.ps1" "$HOME_DIR/hooks/notify-toast.ps1"

# ── ② 알림 앱 복제본 ────────────────────────────────────────
# macOS 알림 스타일(배너=잠깐 / 알림=계속 유지)은 앱 번들ID 단위 설정이라,
# 유형별로 다른 스타일을 주려면 notifier 자체가 두 개여야 한다.
find_notifier_app() {
  local bin app dir
  for app in \
    "$(brew --prefix 2>/dev/null || echo /opt/homebrew)/opt/terminal-notifier/terminal-notifier.app" \
    /opt/homebrew/opt/terminal-notifier/terminal-notifier.app \
    /usr/local/opt/terminal-notifier/terminal-notifier.app \
    /Applications/terminal-notifier.app; do
    [ -d "$app" ] && { printf '%s' "$app"; return 0; }
  done
  # 경로가 다른 설치본: 실행파일에서 거슬러 올라가 같은 계층의 .app 을 찾는다
  bin="$(command -v terminal-notifier || true)"
  [ -n "$bin" ] || return 1
  dir="$(cd "$(dirname "$(readlink "$bin" || printf '%s' "$bin")")" 2>/dev/null && pwd || true)"
  for app in "$dir/../terminal-notifier.app" "$dir/terminal-notifier.app"; do
    [ -d "$app" ] && { (cd "$(dirname "$app")" && printf '%s/%s' "$(pwd)" "$(basename "$app")"); return 0; }
  done
  return 1
}

clone_notifier() { # clone_notifier <표시이름> <번들ID 뒷부분>
  local name="$1" id="$2" dst plist
  dst="$APP_DIR/$name.app"
  if [ -d "$dst" ]; then ok "이미 있음: $name.app"; return; fi
  cp -R "$NOTIFIER_APP" "$dst"
  plist="$dst/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_PREFIX.$id" "$plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleName $name" "$plist"
  /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $name" "$plist" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $name" "$plist"
  # plist 를 고치면 원본 서명이 깨진다 — 임시 서명으로 다시 덮어 실행 거부를 막는다
  command -v codesign >/dev/null 2>&1 && codesign --force --sign - "$dst" >/dev/null 2>&1 || true
  ok "$name.app ($BUNDLE_PREFIX.$id)"
}

# 복제본에는 실행파일이 통째로 들어가므로, 원본은 복제 시점에만 있으면 된다.
ensure_notifier_app() {
  NOTIFIER_APP="$(find_notifier_app || true)"
  [ -n "$NOTIFIER_APP" ] && return 0
  command -v brew >/dev/null 2>&1 || {
    warn "terminal-notifier 가 없고 Homebrew 도 없습니다 — 알림이 뜨지 않습니다"
    echo "     설치: https://github.com/julienXX/terminal-notifier 에서 .app 을 받아 /Applications 에 두고 재실행"
    return 1
  }
  if [ -t 0 ]; then
    printf '  · terminal-notifier 가 없습니다. brew 로 설치할까요? [Y/n] '
    read -r a; case "$a" in [Nn]*) warn "건너뜀 — 알림이 뜨지 않습니다"; return 1 ;; esac
  else
    warn "terminal-notifier 없음 — 비대화형이라 설치를 건너뜁니다.  brew install terminal-notifier"
    return 1
  fi
  brew install terminal-notifier || { warn "brew install 실패"; return 1; }
  NOTIFIER_APP="$(find_notifier_app || true)"
  [ -n "$NOTIFIER_APP" ]
}

if [ "$IS_WSL" = 1 ]; then
  echo "알림 → Windows 토스트 (powershell.exe)"
  PS="$(command -v powershell.exe || echo /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe)"
  if [ -x "$PS" ]; then ok "powershell.exe: $PS"
  else warn "powershell.exe 를 찾지 못함 — WSL interop 이 꺼져 있으면 토스트가 뜨지 않습니다(/etc/wsl.conf 의 [interop])"
  fi
  command -v wslpath >/dev/null 2>&1 || warn "wslpath 없음 — 토스트 스크립트 경로를 Windows 경로로 바꾸지 못합니다"
elif [ "$(uname -s)" != Darwin ]; then
  warn "macOS·WSL 이 아님 — 로컬 알림은 건너뜁니다(Discord 웹훅·상태줄은 동작)"
else
echo "알림 앱 → $APP_DIR"
if ensure_notifier_app; then
  mkdir -p "$APP_DIR"
  clone_notifier "$APP_DONE"   "notify-done"
  clone_notifier "$APP_ACTION" "notify-action"
else
  warn "복제본 없음 — 배너/알림 스타일 구분이 없습니다(알림 자체도 terminal-notifier 가 있어야 뜹니다)"
fi
fi

# ── ③ settings.json 병합 ────────────────────────────────────
SETTINGS="$HOME_DIR/settings.json"
SL_CMD="node $HOME_DIR/statusline/statusline.js"
HOOK="$HOME_DIR/hooks/notify-stop.sh"

echo "설정 → $SETTINGS"
if ! command -v jq >/dev/null 2>&1; then
  warn "jq 없음 — settings.json 은 아래 블록을 직접 붙여넣으세요 (설치: brew install jq / sudo apt install jq)"
  MANUAL=1
else
  [ -f "$SETTINGS" ] || echo '{}' > "$SETTINGS"
  if ! jq -e . "$SETTINGS" >/dev/null 2>&1; then
    warn "settings.json 이 올바른 JSON 이 아님 — 손대지 않습니다. 아래 블록을 직접 붙여넣으세요"
    MANUAL=1
  else
    cp "$SETTINGS" "$SETTINGS.bak-$(date +%Y%m%d%H%M%S)"
    tmp="$SETTINGS.tmp.$$"
    jq --arg sl "$SL_CMD" --arg hook "$HOOK" '
      def entry($arg): { matcher: "*", hooks: [{ type: "command", command: ($hook + " " + $arg) }] };
      # 이미 notify-stop.sh 가 걸린 이벤트는 건드리지 않는다(재실행 안전 + 사용자 훅 보존)
      def add($ev; $arg):
        .hooks[$ev] = ( (.hooks[$ev] // [])
          | if any(.[]?.hooks[]?.command // ""; test("notify-stop\\.sh")) then .
            else . + [entry($arg)] end );
      .statusLine = (.statusLine // { type: "command", command: $sl, padding: 0})
      | .hooks = (.hooks // {})
      | add("Stop"; "done")
      | add("Notification"; "waiting")
      | add("UserPromptSubmit"; "reset")
    ' "$SETTINGS" > "$tmp" && mv "$tmp" "$SETTINGS"
    ok "statusLine·hooks 병합 (원본은 .bak-* 로 백업)"
    jq -e --arg sl "$SL_CMD" '.statusLine.command == $sl' "$SETTINGS" >/dev/null \
      || warn "statusLine 은 기존 설정을 그대로 뒀습니다 — 바꾸려면 command 를 \"$SL_CMD\" 로"
  fi
fi

if [ "${MANUAL:-0}" = 1 ]; then
  cat <<JSON

  "statusLine": { "type": "command", "command": "$SL_CMD", "padding": 0 },
  "hooks": {
    "Stop":             [{ "matcher": "*", "hooks": [{ "type": "command", "command": "$HOOK done"    }] }],
    "Notification":     [{ "matcher": "*", "hooks": [{ "type": "command", "command": "$HOOK waiting" }] }],
    "UserPromptSubmit": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "$HOOK reset"   }] }]
  }
JSON
fi

if [ "$IS_WSL" = 1 ]; then
cat <<EOM

완료.

· 응답 완료는 잠깐 뜨는 토스트, 확인 필요는 닫을 때까지 남는 토스트로 뜹니다
· 토스트가 안 보이면 Windows 설정 > 시스템 > 알림 에서 "Windows PowerShell" 알림과 방해 금지 모드를 확인
· Discord 로도 받으려면 ${HOME_DIR}/discord-webhook.txt 에 웹훅 URL 한 줄
EOM
exit 0
fi

cat <<EOM

완료. 남은 것은 수동 한 번뿐입니다.

· 시스템 설정 > 알림 에서 알림 스타일 지정
    "${APP_DONE}" → 배너 (잠깐 떴다 사라짐)
    "${APP_ACTION}" → 알림 (누를 때까지 유지)
· iTerm 탭 이름을 알림 제목에 쓰려면 시스템 설정 > 개인정보 보호 > 자동화 에서 터미널의 iTerm 제어 허용
· Discord 로도 받으려면 ${HOME_DIR}/discord-webhook.txt 에 웹훅 URL 한 줄
EOM
