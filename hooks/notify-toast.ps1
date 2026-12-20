# WSL 용 Windows 토스트 알림 — notify-stop.sh 가 powershell.exe 로 부른다
#   usage: powershell.exe -File notify-toast.ps1 <base64(UTF-8 JSON)>
#   JSON : { title, subtitle, message, sound, tag, persist }
#     sound   : Default | IM | Mail | Reminder  (ms-winsoundevent:Notification.<sound>)
#     tag     : 세션 키 — 같은 tag 는 이전 토스트를 덮어써 세션당 알림 하나만 남긴다
#     persist : true 면 닫을 때까지 남는 reminder 토스트(확인 필요), false 면 잠깐 뜨는 토스트(응답 완료)
# 한글·이모지를 명령줄 인코딩에 맡기지 않으려고 내용을 base64 하나로 받는다.
param([string]$Payload)

$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json

[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]

function esc([string]$s) { [Security.SecurityElement]::Escape($s) }

$lines = "<text>$(esc $p.title)</text>"
if ($p.subtitle) { $lines += "<text>$(esc $p.subtitle)</text>" }
if ($p.message)  { $lines += "<text>$(esc $p.message)</text>" }

# reminder 시나리오는 버튼이 하나 있어야 화면에 남는다 — 시스템 닫기 버튼을 단다
if ($p.persist) {
  $scenario = ' scenario="reminder"'
  $actions  = '<actions><action content="닫기" arguments="dismiss" activationType="system"/></actions>'
} else { $scenario = ''; $actions = '' }

$sound = if ($p.sound) { $p.sound } else { 'Default' }
$xml = @"
<toast$scenario>
  <visual><binding template="ToastGeneric">$lines</binding></visual>
  <audio src="ms-winsoundevent:Notification.$sound"/>
  $actions
</toast>
"@

$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($xml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
$toast.Group = 'claude'
if ($p.tag) { $toast.Tag = ([string]$p.tag).Substring(0, [Math]::Min(64, ([string]$p.tag).Length)) }

# 따로 등록한 앱이 없으므로 Windows PowerShell 의 AppUserModelID 로 보낸다(알림 센터에 그 이름으로 뜬다)
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
