#!/usr/bin/env bash
# claude-enhanced-monitor 설치
# statusline.js 와 알림 훅을 ~/.claude 아래에 심볼릭 링크한다.
# 환경변수로 위치 변경 가능: CLAUDE_HOME(기본 ~/.claude)
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOME_DIR="${CLAUDE_HOME:-$HOME/.claude}"

link() { # link <src> <dst>
  local src="$1" dst="$2"
  if [ -e "$dst" ] && [ ! -L "$dst" ]; then
    echo "  ⚠ 건너뜀 (실파일 존재 — 백업 후 재실행): $dst"; return
  fi
  ln -sfn "$src" "$dst"
  echo "  ✓ ${dst#$HOME_DIR/}"
}

mkdir -p "$HOME_DIR/statusline" "$HOME_DIR/hooks"

echo "상태줄 → $HOME_DIR/statusline"
link "$SRC/statusline/statusline.js" "$HOME_DIR/statusline/statusline.js"

echo "알림 훅 → $HOME_DIR/hooks"
for f in "$SRC"/hooks/*.sh; do
  link "$f" "$HOME_DIR/hooks/$(basename "$f")"
done

command -v terminal-notifier >/dev/null 2>&1 || \
  echo $'\n⚠ terminal-notifier 가 없습니다 — 알림이 뜨지 않습니다.  brew install terminal-notifier'

cat <<EOF

완료. ${HOME_DIR}/settings.json 에 아래를 넣으세요.

  "statusLine": {
    "type": "command",
    "command": "node ${HOME_DIR}/statusline/statusline.js",
    "padding": 0
  },
  "hooks": {
    "Stop":             [{ "matcher": "*", "hooks": [{ "type": "command", "command": "\$HOME/.claude/hooks/notify-stop.sh done"    }] }],
    "Notification":     [{ "matcher": "*", "hooks": [{ "type": "command", "command": "\$HOME/.claude/hooks/notify-stop.sh waiting" }] }],
    "UserPromptSubmit": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "\$HOME/.claude/hooks/notify-stop.sh reset"   }] }]
  }

· Discord 로도 받으려면: ${HOME_DIR}/discord-webhook.txt 에 웹훅 URL 한 줄
· iTerm2 세션 이름을 제목에 쓰려면 터미널에 '시스템 설정 > 개인정보 보호 > 자동화' 권한 필요
EOF
