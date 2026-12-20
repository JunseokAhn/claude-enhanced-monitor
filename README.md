# claude-enhanced-monitor

[Claude Code](https://claude.com/claude-code) 를 여러 세션 띄워놓고 쓸 때
**지금 무슨 상태인지** 알려주는 상태줄 + 알림 훅. macOS 와 Windows WSL 에서 동작한다.
macOS 는 `terminal-notifier`, WSL 은 Windows 기본 `powershell.exe` 로 알림을 띄운다.

## 상태줄

```
myrepo  fix/42-notify  fix(notify): 대기 사유를 …  ▓▓▓ 세션: 62%/2hr20m ░░  ▓▓ 토큰: 380k/1M ░░░░
└ 레포 · 브랜치 · 최근 커밋                        └ 5시간 한도 잔량       └ 컨텍스트 잔량
```

한 줄 standalone 스크립트(`statusline/statusline.js`). Node 만 있으면 되고 외부 패키지가 없다.

- 좌측이 넘치면 커밋 → 브랜치 순으로 잘려 **게이지는 항상 보인다**
- 한글 폭(2칸)을 계산해 자르므로 CJK 커밋 제목에서도 줄이 안 깨진다
- 터미널 폭은 Claude 가 넘겨주는 `COLUMNS` 를 그대로 쓴다 (wrap 원천 차단)
- **주간 한도가 10% 미만이면 세션 바가 노랗게 바뀐다** — 수치는 언제나 5시간 한도, 주간 상황은 색으로만
- **첫 렌더에도 물음표가 안 뜬다** — 하네스가 아직 안 넘겨준 값은 `statusline/.cache.json` 의 직전 값으로 채운다
- 표시가 자주 바뀌면 아무 일 없는 탭에도 활동 표시가 켜지므로, 토큰은 윈도우 1% · 리셋은 10분 단위로 내려 찍는다

| 환경변수 | 효과 |
| --- | --- |
| `STATUSLINE_REPO_LINK=1` | 레포명 클릭 시 폴더 열기(OSC8)를 켠다. iTerm2 는 렌더마다 벨이 울려 기본은 꺼둔다 |
| `STATUSLINE_NO_CACHE=1` | 캐시를 읽지도 쓰지도 않는다. 첫 렌더 폴백과 세션 간 한도 병합이 함께 사라진다 |
| `statusline/.debug` 파일 | 렌더마다 출력 해시를 `render.log` 에 남긴다(진단용) |

## 알림

`hooks/notify-stop.sh` 하나가 세 훅(`Stop`·`Notification`·`UserPromptSubmit`)을 겸한다.

| 상태 | 알림 | 소리 |
| --- | --- | --- |
| 응답 완료 | ✅ `세션이름 · 응답 완료` | Glass |
| 도구 권한 게이트 | 🔐 `… · 권한 필요` + 도구명 | Funk |
| 질문/선택 박스 | ❓ `… · 질문/선택` | Ping |
| 그 외 입력 대기 | 💬 `… · 입력 대기` | default |

- **클릭하면 그 세션으로 복귀** — iTerm2 는 세션 GUID 로 탭까지 지목, VS Code·IntelliJ·Terminal 은 앱을 앞으로
- **제목은 iTerm 탭 이름** (예 `dropai-fe: 스킬개선`), 못 읽으면 레포명. 워크트리 안에서도 워크트리 폴더명이 아니라 실제 레포명이 나온다
- **응답 완료는 배너, 확인 필요는 계속 뜨는 알림** — macOS 알림 스타일이 앱 단위 설정이라 notifier 복제본 두 개를 쓴다(없으면 하나로 폴백)
- **세션당 알림 하나** — 대기/완료가 같은 슬롯을 공유해 최신 상태만 남는다
- **중복 억제** — 응답 완료 직후 따라오는 유휴 입력대기는 세션별 마커로 걸러낸다
- `~/.claude/discord-webhook.txt` 에 웹훅 URL 을 넣으면 Discord 채널에도 같은 줄이 쌓인다

### WSL (Windows)

WSL 안에서 돌리면(`/proc/sys/kernel/osrelease` 에 `microsoft`) 알림을 Windows 토스트로 띄운다.
판별·중복 억제·Discord 는 macOS 와 같고, 화면에 띄우는 부분만 다르다.

| 항목 | macOS | WSL |
| --- | --- | --- |
| 알림 도구 | `terminal-notifier` 복제본 2개 | `powershell.exe` + `hooks/notify-toast.ps1` |
| 응답 완료 / 확인 필요 구분 | 앱별 배너·알림 스타일 | 잠깐 뜨는 토스트 / 닫을 때까지 남는 reminder 토스트 |
| 소리 | Glass · Funk · Ping · default | Notification.Default · Reminder · IM · Mail |
| 세션당 알림 하나 | `-group` | 토스트 `Tag` |
| 클릭 | 그 세션으로 복귀 | 닫기만 함 — Windows Terminal 은 바깥에서 특정 탭을 지목할 방법이 없음 |
| 제목 | iTerm 탭 이름, 없으면 레포명 | 레포명 |

- 알림 센터에는 `Windows PowerShell` 이름으로 뜬다 — 따로 등록한 앱 ID 가 없어서다
- `powershell.exe` 는 뜨는 데 1초 가까이 걸려 백그라운드로 띄운다 → 훅은 바로 끝난다
- WSL interop 이 꺼져 있으면(`/etc/wsl.conf` 의 `[interop]`) 토스트가 뜨지 않는다

## 설치

```
git clone https://github.com/JunseokAhn/claude-enhanced-monitor.git
cd claude-enhanced-monitor
./install.sh
```

macOS·WSL 모두 같은 명령이다. install.sh 가 하는 일:

1. `statusline/statusline.js` 와 `hooks/*.sh` 를 `~/.claude/` 아래에 **복사** — 설치 뒤에는 레포가 없어도 동작한다
2. `terminal-notifier.app` 을 `~/Applications` 에 **두 벌 복제** — 번들ID 만 달라서 알림 스타일을 유형별로 나눌 수 있다
   (WSL 에서는 복제 대신 `notify-toast.ps1` 을 복사하고 `powershell.exe` 가 실행되는지만 확인)
3. `~/.claude/settings.json` 에 `statusLine`·`hooks` 를 **병합** — 기존 설정은 그대로 두고 없는 것만 넣는다

여러 번 돌려도 안전하다. 내용이 같으면 건너뛰고, 다르면 이전 파일을 `.bak-<시각>` 으로 남기고 갱신한다.
이미 있는 앱과 이미 걸린 훅은 다시 만들지 않는다.
`terminal-notifier` 가 없으면 `brew` 로 설치할지 묻고, `jq` 가 없거나 `settings.json` 이 깨져 있으면
병합 대신 붙여넣을 블록을 출력한다.

**설치 후 한 번은 손으로 (macOS)** — *시스템 설정 > 알림* 에서 `Claude 응답 완료` 는 **배너**,
`Claude 확인 필요` 는 **알림** 으로 지정한다. 알림 스타일은 앱 소유자가 아니라 사용자가 정하는
값이라 스크립트가 대신 바꿀 수 없다. 이걸 안 하면 두 앱이 같은 스타일로 뜰 뿐 동작은 정상이다.

| 환경변수 | 기본값 |
| --- | --- |
| `CLAUDE_HOME` | `~/.claude` |
| `NOTIFIER_APP_DIR` | `~/Applications` |
| `NOTIFIER_BUNDLE_PREFIX` | `com.claude-enhanced-monitor` |

## 비고

- `terminal-notifier` 필요 — 없으면 알림이 뜨지 않는다(상태줄은 정상 동작). install.sh 가 `brew` 로 설치를 제안한다.
- iTerm 탭 이름을 제목에 쓰려면 *시스템 설정 > 개인정보 보호 및 보안 > 자동화* 에서 터미널의 iTerm 제어를 허용해야 한다. 거부해도 레포명으로 폴백한다.
- 알림 앱 복제본이 없으면 알림은 그대로 뜨지만 배너/알림 스타일 구분만 사라진다(`terminal-notifier` 하나로 폴백).
- `jq` 가 있으면 `settings.json` 을 자동 병합한다. macOS 15 기준 `/usr/bin/jq` 로 기본 탑재, WSL 은 `sudo apt install jq`.
- `brew install coreutils` 로 `gtimeout` 이 있으면 세션 이름 조회에 3초 제한이 걸린다.
- `~/.claude/notify-debug` 파일을 만들어두면 훅이 받은 메시지가 `notify-debug.log` 에 쌓인다.
