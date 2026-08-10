#!/usr/bin/env node
// Claude Code statusLine — 단일 standalone 스크립트
// 입력: statusLine JSON(stdin) + COLUMNS(env, 터미널 폭)
// 단일 줄: 레포명(클릭링크) 브랜치 커밋명 ……(우측정렬)…… [세션 남은%·리셋] [컨텍스트 남은%]
//   - 커밋이 길면 우측 바와의 사이 공간만큼만 보이고 잘림(…). 세션명·git 변경량은 표시 안 함.
//
// 데이터 출처(전부 stdin):
//   context_window.remaining_percentage  → 컨텍스트 남은%(윈도우 크기 자동: 200k/1M 반영)
//   rate_limits.five_hour.{used_percentage,resets_at} → 세션 사용량/리셋시각
//   session_name                          → 세션명(/rename·자동 제목 즉시 반영)
//   cwd, model                            → git/경로
const { execSync } = require("child_process");
const path = require("path");

const E = "\u001b";
const RIGHT_MARGIN = 4; // 우측 안전 여백. COLUMNS 가 Claude 렌더 폭과 정확히 일치하므로 마지막 칸만 피하면 됨(여유 4칸).

function shCap(cmd) {
  try { return require("child_process").execSync(cmd, { encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim(); }
  catch { return ""; }
}
function detectWidth() {
  // Claude Code v2.1.153+ 는 statusLine 실행 직전에 COLUMNS 를 "자신이 렌더링에 쓰는 폭"으로
  // 설정한다(공식 문서). 이 값을 그대로 쓰면 폭 불일치로 인한 wrap 이 원천 차단된다.
  // statusLine 엔 controlling TTY 가 없어 tput/ps-stty 추적은 불필요·부정확 → 제거.
  const env = parseInt(process.env.COLUMNS || "", 10);
  if (env > 0) return env;
  const t = parseInt(shCap("tput cols"), 10); // 구버전/예외 폴백
  return t > 0 ? t : 80;
}
const W = Math.max(20, detectWidth() - RIGHT_MARGIN);

// ── 색/스타일 ────────────────────────────────────────────────
const C = { repo: 37, branch: 170, commit: 238, changes: 179, name: 130, dim: 244 };
const paint = (s, fg) => `${E}[1;38;5;${fg}m${s}${E}[0m`;
// 레포명 클릭 링크(OSC8)는 기본 끔 — iTerm2 가 OSC8 종료자 BEL(0x07)을 실제 벨로
// 처리해서, 렌더될 때마다 벨이 울리고 "just rang a bell" 알림과 탭 벨 아이콘이 뜬다.
// 종료자를 ST(ESC\) 로 바꾸는 길은 막혀 있다: Claude Code 번들 ansi-regex 가 OSC 종료자로
//  만 처리해서(ST 패턴 0건), ST 로 바꾸면 URI 가 가시폭으로 잡혀 아래 줄섞임이 재발한다.
// STATUSLINE_REPO_LINK=1 로 되살릴 수 있다(벨도 같이 돌아옴).
// JediTerm(IntelliJ) 등 OSC8 미지원 터미널에선 어차피 생략(파싱 깨져 색 누수되는 것 방지).
const OSC8_OK = process.env.STATUSLINE_REPO_LINK === "1" &&
  !/jediterm|jetbrains/i.test((process.env.TERMINAL_EMULATOR || "") + " " + (process.env.TERM_PROGRAM || ""));
// OSC8 종료는 ST(ESC\) 가 아니라 BEL() 로. 줄섞임 근본원인:
//   Claude/Ink 의 폭 측정기(ansi-regex)가 BEL 종료 OSC 만 제거하는 버전이면,
//   ST 종료 OSC8 의 URI(file://…)가 가시폭으로 잡혀 레포줄을 실제보다 ~URL길이만큼 넓게 오인 →
//   존재하지 않는 wrap 을 가정 → 행 수 어긋남 → 스크롤백 커밋 시 인접 줄과 문자 겹침.
//   BEL 종료는 ansi-regex v5/v6 모두 제거 + iTerm 등 대부분 터미널이 하이퍼링크로 지원.
const BEL = "\u0007"; // BEL 0x07
const osc8 = (uri, text) => OSC8_OK ? `${E}]8;;file://${uri}${BEL}${text}${E}]8;;${BEL}` : text;
const BAR = {
  // 진행률 = 배경색 채움(채운 칸=fillBg, 빈 칸=emptyBg), 글씨는 흰색 균일
  context: { width: 16, fillBg: 68, emptyBg: 18, fillFg: 255, emptyFg: 255 },
  // 세션 바는 항상 5시간 한도 수치를 보여주고, 주간 한도 상황은 색으로만 알린다.
  //   session      기본(빨강)
  //   sessionWeek  주간 한도 10% 미만(노랑)
  session: { width: 18, fillBg: 167, emptyBg: 52, fillFg: 255, emptyFg: 255 },
  sessionWeek: { width: 18, fillBg: 178, emptyBg: 94, fillFg: 232, emptyFg: 255 },
};

// ── 폭 계산(ANSI/OSC8 제거 + CJK 2칸) ────────────────────────
const STRIP = /\u001b\[[0-9;]*m|\u001b\]8;;[\s\S]*?(?:\u0007|\u001b\\)/g;
function isWide(cp) {
  return (cp >= 0x1100 && cp <= 0x115F) || (cp >= 0x2E80 && cp <= 0xA4CF) ||
    (cp >= 0xAC00 && cp <= 0xD7A3) || (cp >= 0xF900 && cp <= 0xFAFF) ||
    (cp >= 0xFE30 && cp <= 0xFE4F) || (cp >= 0xFF00 && cp <= 0xFF60) ||
    (cp >= 0xFFE0 && cp <= 0xFFE6) || (cp >= 0x1F300 && cp <= 0x1FAFF) ||
    (cp >= 0x20000 && cp <= 0x3FFFD);
}
function visW(s) {
  let w = 0;
  for (const ch of s.replace(STRIP, "")) w += isWide(ch.codePointAt(0)) ? 2 : 1;
  return w;
}
function truncW(s, max) {
  let w = 0, out = "";
  for (const ch of s) { const cw = isWide(ch.codePointAt(0)) ? 2 : 1; if (w + cw > max) break; w += cw; out += ch; }
  return out;
}
function align(left, right) {
  const gap = W - visW(left) - visW(right);
  // gap<1 이면 이미 꽉 참 → 공백 끼우지 않음(끼우면 W 초과→wrap). 초과분은 clampW 가 잘라냄.
  return gap < 1 ? left + right : left + " ".repeat(gap) + right;
}
// ANSI/OSC8 을 보존하며 가시폭을 max 로 자르는 최종 안전 클램프(어떤 경우에도 줄넘침 방지).
function clampW(s, max) {
  let w = 0, out = "", i = 0;
  while (i < s.length) {
    if (s[i] === E) {
      const rest = s.slice(i + 1);
      let m = /^\[[0-9;]*m/.exec(rest);                 // SGR: ESC [ ... m
      if (m) { out += E + m[0]; i += 1 + m[0].length; continue; }
      m = /^\]8;;[\s\S]*?(?:\x07|\x1b\\)/.exec(rest);            // OSC8: ESC ] 8;; ... ESC \
      if (m) { out += E + m[0]; i += 1 + m[0].length; continue; }
      out += s[i]; i++; continue;                       // 기타 ESC: 보수적으로 1글자
    }
    const cp = s.codePointAt(i), ch = String.fromCodePoint(cp), cw = isWide(cp) ? 2 : 1;
    if (w + cw > max) break;
    w += cw; out += ch; i += ch.length;
  }
  return out + E + "[0m";
}

// ── 진행바(막대 위 텍스트) ───────────────────────────────────
function bar(percent, text, st) {
  const w = st.width, p = Math.max(0, Math.min(100, percent));
  // 한글 등 wide 글자 폭(visW) 기준으로 가운데 정렬
  let t = visW(text) > w ? truncW(text, w) : text;
  const pad = w - visW(t), left = Math.floor(pad / 2);
  const disp = " ".repeat(left) + t + " ".repeat(pad - left);
  const fillCols = Math.round((p / 100) * w);
  // 진행률 = 배경색(채운 칸=fillBg, 빈 칸=emptyBg), 글씨는 흰색 균일
  let out = "", col = 0;
  for (const ch of disp) {
    const cw = isWide(ch.codePointAt(0)) ? 2 : 1;
    const bg = col < fillCols ? st.fillBg : st.emptyBg;
    const fg = col < fillCols ? st.fillFg : st.emptyFg;
    out += `${E}[48;5;${bg}m${E}[1;38;5;${fg}m${ch}`;
    col += cw;
  }
  return out + `${E}[0m`;
}
function hhmm(msLeft) {
  const m = Math.max(0, Math.round(msLeft / 60000));
  const p = (n) => String(n).padStart(2, "0");
  return `${p(Math.floor(m / 60))}:${p(m % 60)}`;
}
// 리셋 "시각" 을 그대로 표기한다(카운트다운 아님).
//
// 남은 시간을 세면 resets_at 이 고정이어도 현재 시각이 흘러 눈금마다 문자열이 바뀐다.
// 그러면 아무 일도 없는 유휴 탭이 주기적으로 깨어나 터미널 활동 표시가 켜진다
// (실측 33.6시간: 세션 바 변경의 72% 가 카운트다운만 바뀐 것이었고, 전체 변경의 42%).
// 절대 시각은 창이 실제로 굴러갈 때까지 고정이라, 같은 정보를 주면서 드리프트가 없다.
// 시간 표기 방식 — 여기 한 줄만 바꾸면 전환된다.
//   "countdown" 남은 시간 (2hr30m). 읽기 쉽지만 현재 시각이 흘러 10분 눈금마다
//              문자열이 바뀌므로, 아무 일 없는 유휴 탭이 10분마다 깨어난다.
//   "clock"    리셋 시각 (21:30). 창이 굴러갈 때까지 고정이라 드리프트가 없다.
const RESET_STYLE = "countdown";
function fmtReset(resetsAt, now) {
  if (!resetsAt) return "";
  const ms = resetsAt * 1000;
  if (ms <= now) return "";                       // 이미 지난 스냅샷 → 표기 생략
  const p = (n) => String(n).padStart(2, "0");
  if (RESET_STYLE === "clock") {
    const d = new Date(ms);
    if (ms - now >= 86400000) return `/${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return `/${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  // 카운트다운: 10분 단위로 내림(1분 단위면 매분 전 탭이 함께 깜빡인다).
  const q = Math.floor((ms - now) / 60000 / 10) * 10;
  return `/${Math.floor(q / 60)}hr${p(q % 60)}m`;
}
function fmtTokens(n) {
  if (n >= 1e6) { const m = n / 1e6; return (m % 1 === 0 ? m : m.toFixed(1)) + "M"; }
  return Math.round(n / 1000) + "k";
}

// ── 캐시 ─────────────────────────────────────────────────────
// 첫 렌더에는 하네스가 context_window/rate_limits 를 안 실어준다(문서: "null if no
// messages yet"). API 응답이 한 번 와야 채워지므로 스크립트 쪽에선 막을 수 없고,
// 직전 값을 보여주는 것으로만 완화한다. 캐시값도 틀린 값이 아니라 별도 표시는 하지 않는다
// (한도는 계정 단위 병합값이라 오히려 최신, 컨텍스트는 유휴 중 변하지 않음, 만료분은 폐기).
const CACHE = path.join(__dirname, ".cache.json");
const CTX_TTL = 24 * 3600 * 1000, CTX_MAX = 50;
// STATUSLINE_NO_CACHE=1 이면 캐시를 읽지도 쓰지도 않는다(원인 격리용 스위치).
// 끄면 첫 렌더 폴백과 세션 간 한도 병합이 함께 사라진다.
const CACHE_OFF = process.env.STATUSLINE_NO_CACHE === "1";
function readCache() {
  if (CACHE_OFF) return {};
  try { const c = JSON.parse(require("fs").readFileSync(CACHE, "utf8")); return c && typeof c === "object" ? c : {}; }
  catch { return {}; }
}
function writeCache(c) {
  if (CACHE_OFF) return;
  // 10 세션이 동시에 쓰므로 tmp+rename 으로 찢긴 읽기를 막는다.
  const fs = require("fs"), tmp = `${CACHE}.${process.pid}`;
  try { fs.writeFileSync(tmp, JSON.stringify(c)); fs.renameSync(tmp, CACHE); }
  catch { try { fs.unlinkSync(tmp); } catch {} }
  // rename 전에 프로세스가 죽으면 tmp 가 남는다. 쓰기는 밀리초 단위라
  // 1 분 넘은 tmp 는 확실히 고아 → 다른 세션이 쓰는 중인 파일을 건드리지 않고 청소한다.
  try {
    const base = path.basename(CACHE), dir = path.dirname(CACHE), cutoff = Date.now() - 60000;
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith(base + ".")) continue;
      const p = path.join(dir, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}
function pruneCtx(ctx, now) {
  const keys = Object.keys(ctx);
  for (const k of keys) if (!ctx[k] || now - (ctx[k].at || 0) > CTX_TTL) delete ctx[k];
  const left = Object.keys(ctx).sort((a, b) => (ctx[b].at || 0) - (ctx[a].at || 0));
  for (const k of left.slice(CTX_MAX)) delete ctx[k];
}

// ── 렌더 계측(임시 진단) ─────────────────────────────────────
// statusline/.debug 파일이 있을 때만 동작. 렌더마다 한 줄 남긴다:
//   시각 / 세션8 / 폭 / 전체해시 / 좌측해시 / 세션바 / 토큰바
// 하네스는 출력이 직전과 같으면 상태를 갱신하지 않으므로(터미널 쓰기 없음),
// 해시가 연속으로 바뀌는 세션 = 실제로 터미널에 출력이 나가는 세션이다.
// iTerm2 활동 표시가 어느 세션에서 왜 뜨는지 확정하는 용도. 확인 후 제거할 것.
const TRACE_FLAG = path.join(__dirname, ".debug");
const TRACE_LOG = path.join(__dirname, "render.log");
const TRACE_MAX = 5 * 1024 * 1024;
function traceRender(d, line, parts) {
  try {
    const fs = require("fs");
    if (!fs.existsSync(TRACE_FLAG)) return;
    try { if (fs.statSync(TRACE_LOG).size > TRACE_MAX) return; } catch {}
    const h = (s) => require("crypto").createHash("md5").update(s).digest("hex").slice(0, 8);
    const plain = (s) => s.replace(STRIP, "").trim();
    const t = new Date();
    const p = (n) => String(n).padStart(2, "0");
    fs.appendFileSync(TRACE_LOG, [
      `${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`,
      (d.session_id || "-").slice(0, 8),
      parts.W,
      h(line),                 // 전체 출력 — 이게 바뀌면 터미널에 쓰기가 발생
      h(plain(parts.left)),    // 좌측(레포·브랜치·커밋)만
      plain(parts.sessionBar),
      plain(parts.contextBar),
    ].join("\t") + "\n");
  } catch {}
}

// ── git ──────────────────────────────────────────────────────
function makeGit(cwd) {
  return (args) => {
    try { return execSync("git " + args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
    catch { return ""; }
  };
}
function repoInfo(cwd, git) {
  let root = "";
  const common = git("rev-parse --path-format=absolute --git-common-dir");
  if (common) { root = common.replace(/\/\.git\/?$/, ""); if (root === common) root = path.dirname(common); }
  else root = git("rev-parse --show-toplevel") || cwd;
  return { root, name: path.basename(root) || path.basename(cwd) || cwd };
}

// ── 입력 ─────────────────────────────────────────────────────
function readStdin() {
  return new Promise((res) => {
    let raw = ""; process.stdin.on("data", d => raw += d);
    process.stdin.on("end", () => res(raw));
    // 폴백 타임아웃은 unref → 입력이 정상 종료되면 타이머가 이벤트루프를 잡아두지 않고 즉시 종료.
    setTimeout(() => res(raw), 400).unref();
  });
}

(async () => {
  let d = {};
  try { d = JSON.parse(await readStdin()); } catch {}
  const cwd = d.cwd || (d.workspace && d.workspace.current_dir) || process.cwd();
  const now = Date.now();
  const sid = d.session_id || "";
  const cache = readCache();
  const ctxCache = (cache.ctx && typeof cache.ctx === "object") ? cache.ctx : (cache.ctx = {});
  let dirty = false;
  const git = makeGit(cwd);
  const inGit = git("rev-parse --is-inside-work-tree") === "true";

  // ── git 정보: 레포(클릭) · 브랜치 · 커밋 ──
  // 세션명/변경량(+,-)은 의도적으로 제거 → 단일 줄 + git diff 호출도 생략(실행 경량화).
  let repoCell = "", repoName = "", branch = "", commit = "";
  if (inGit) {
    const { root, name } = repoInfo(cwd, git);
    repoName = name;
    repoCell = osc8(root, paint(name, C.repo));
    branch = git("branch --show-current") || git("rev-parse --short HEAD") || "";
    commit = git("log -1 --pretty=%s") || "";
  }

  // ── 우측(우측정렬): 세션 바 + 토큰 바 ──
  // 세션 바: 한도 버킷 중 "가장 빠듯한 쪽"을 표시.
  //   한도는 five_hour(세션) 하나가 아니라 seven_day(주간) 등 여러 개고,
  //   그중 무엇이든 소진되면 차단된다. 5h 만 보면 5h 가 10% 남았는데도
  //   주간이 먼저 말라 갑자기 막히는 상황을 못 잡는다.
  //   ※ seven_day_opus(Opus 주간)는 하네스가 stdin 에 안 실어줌 → /usage 로만 확인 가능.
  //
  // stdin 의 rate_limits 는 "이 세션이 마지막으로 받은 응답 헤더" 다($Pt = kOu(headers)).
  // 세션마다 마지막 요청 시각이 달라 스냅샷 신선도가 제각각이고, 헤더는 통째로 교체되며
  // kOu 는 utilization·reset 헤더가 둘 다 있을 때만 그 버킷을 담는다. 그래서 어떤 세션엔
  // 7d 가 아예 없어 계정은 하나인데 세션마다 다른 한도가 뜬다.
  //
  // 캐시에는 버킷별 "가장 최신 관측" 을 병합해 남긴다. 최신 판별:
  //   - 창이 갱신되면 resets_at 이 커짐        → resets_at 이 큰 쪽이 최신
  //   - 같은 창에서 사용률은 단조 증가         → resets_at 이 같으면 remain 이 작은 쪽이 최신
  //
  // ※ 표시에는 병합값을 쓰지 않는다. 늘 최신값을 쓰면 한 세션의 사용량 변화가 유휴 세션
  //   전부의 표시를 바꾸고, 그때마다 모든 탭에 출력이 나가 터미널 활동 표시가 폭발한다
  //   (실측: 계정 사용량 1% 변화마다 10~12 세션이 동시에 갱신).
  //   유휴 세션은 조용해야 하므로 자기 stdin 값을 그대로 쓰고, stdin 에 아예 없는 버킷만
  //   캐시에서 빌려온다. 세션 간 값이 몇 % 어긋날 수 있지만 어느 한도가 걸리는지는 일치한다.
  let sessionBar = bar(0, "한도: –", BAR.session);
  const fresh = {};
  for (const [key, label] of [["five_hour", "5h"], ["seven_day", "7d"]]) {
    const b = d.rate_limits && d.rate_limits[key];
    if (!b || b.used_percentage == null) continue;
    fresh[label] = { label, remain: Math.max(0, 100 - Number(b.used_percentage)), resets_at: Number(b.resets_at) || 0 };
  }
  const prev = {};
  for (const e of (Array.isArray(cache.limits) ? cache.limits : [])) {
    // 리셋 시각이 지난 관측은 창이 이미 굴러가 무의미 → 버린다.
    if (e && e.label && (!e.resets_at || e.resets_at * 1000 > now)) prev[e.label] = e;
  }
  // 캐시에 남길 병합값 — 7d 를 못 받는 세션이 빌려 쓸 수 있게.
  const merged = [];
  for (const label of ["5h", "7d"]) {
    const a = prev[label], b = fresh[label];
    const pick = !a ? b : !b ? a
      : b.resets_at > a.resets_at ? b
      : a.resets_at > b.resets_at ? a
      : (b.remain < a.remain ? b : a);
    if (pick) merged.push(pick);
  }
  if (merged.length && JSON.stringify(merged) !== JSON.stringify(cache.limits)) { cache.limits = merged; dirty = true; }
  // 표시용 — 자기 stdin 우선, 없는 버킷만 캐시에서.
  const cands = [];
  for (const label of ["5h", "7d"]) {
    const pick = fresh[label] || prev[label];
    if (pick) cands.push(pick);
  }
  const five = cands.find((c) => c.label === "5h");
  const seven = cands.find((c) => c.label === "7d");
  if (five) {
    // 수치는 언제나 5시간 한도만 쓴다. 주간으로 대체하면 남은 시간 단위가 일/날짜로
    // 바뀌어 표기 형식이 갈린다. 주간 상황은 아래에서 바 색으로만 알린다.
    const t = five;
    // 주간 한도 신호(수치 대신 색): 10% 미만이면 노랑.
    //
    // 두 버킷의 남은 %를 비교하지 않는다. 주간은 7일치라 절대량이 훨씬 크고, API 가
    // 주는 값은 utilization(비율)과 reset(시각)뿐이라 총량이 없어 절대량 비교가 불가능하다.
    // 비율끼리 견주면 5h 89% / 7d 80% 처럼 둘 다 여유로운데도 주간이 "더 빠듯"으로 잡힌다.
    const style = seven && seven.remain < 10 ? BAR.sessionWeek : BAR.session;
    sessionBar = bar(t.remain, `세션: ${t.remain}%${fmtReset(t.resets_at, now)}`, style);
  }
  // 컨텍스트 바: 남은% + 남은 토큰(구체 수치)
  //
  // 분모는 명목 윈도우(context_window_size) 그대로 — 1M 모델이면 1M 으로 읽힌다.
  // 다만 실제 autocompact 는 (윈도우 − 출력예약 20k − 버퍼 13k) 를 넘을 때 걸리므로
  // 바가 0 이 되기 전에 압축이 터진다. 1M 에선 약 3%, 200k 에선 약 16% 남은 지점.
  // 그 3%/16% 가 "곧 압축" 을 뜻하는 하한선이라고 보면 된다.
  //
  // stdin 의 remaining_percentage 는 output_tokens 를 사용량에서 빼므로 쓰지 않고,
  // current_usage 에서 직접 합산한다.
  let contextBar = bar(0, "토큰: –", BAR.context);
  const cw = d.context_window;
  if (cw && cw.remaining_percentage != null) {
    const size = Number(cw.context_window_size) || 0;
    let used = 0;
    const u = cw.current_usage;
    // output_tokens 도 다음 요청의 입력으로 되돌아오므로 사용량에 포함한다.
    if (u && typeof u === "object") used = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) + (Number(u.output_tokens) || 0);
    else if (typeof u === "number") used = u;
    // current_usage 가 없으면 stdin 잔여율(원본 윈도우 기준)에서 사용량을 역산.
    else if (size) used = Math.round(size * (100 - Number(cw.remaining_percentage)) / 100);
    const r = size ? Math.max(0, Math.min(100, (size - used) / size * 100)) : Number(cw.remaining_percentage);
    // 남은 토큰은 윈도우의 1% 단위로 내림해서 표시한다. 1k 단위로 그대로 쓰면 작업 중
    // 2 초마다 문자열이 바뀌어(실측 1043건) 화면에 글자가 안 나오는 백그라운드 작업에도
    // 탭 활동 표시가 계속 켜진다. 1% 단위면 같은 데이터에서 변경이 83% 줄고(181건),
    // 1M 은 10k·200k 는 2k 단위라 읽기에 충분한 해상도가 남는다.
    // 내림이라 남은 양을 과대 표시하지 않는다.
    const step = size ? Math.max(1000, Math.round(size / 100)) : 0;
    const remRaw = size ? Math.max(0, size - used) : null;
    const remTok = remRaw != null ? Math.floor(remRaw / step) * step : null;
    const txt = remTok != null ? `${fmtTokens(remTok)}/${fmtTokens(size)}` : `${Math.round(r)}%`;
    contextBar = bar(r, `토큰: ${txt}`, BAR.context);
    if (sid) { ctxCache[sid] = { r, txt, at: now }; dirty = true; }
  } else if (sid && ctxCache[sid]) {
    // 컨텍스트는 세션마다 달라 session_id 로 캐시. 재개 직후 첫 렌더에서 직전 값을 쓴다.
    const c = ctxCache[sid];
    contextBar = bar(Number(c.r) || 0, `토큰: ${c.txt}`, BAR.context);
  }
  const right = sessionBar + "  " + contextBar;

  // ── 좌측: 레포 · 브랜치 · 커밋(우측 바와의 사이 공간만큼만, 길면 커밋이 잘림) ──
  const GAP = 1;                        // 좌측 텍스트와 우측 바 사이 최소 간격
  const availLeft = W - visW(right) - GAP;
  let left;
  if (inGit) {
    const sep1 = " ", sep2 = " ";
    const fixed = visW(repoName) + sep1.length + visW(branch) + sep2.length;
    const avail = availLeft - fixed;    // 커밋이 차지할 수 있는 폭
    let cm = commit;
    if (avail > 1 && visW(cm) > avail) cm = truncW(cm, avail - 1) + "…";
    else if (avail <= 1) cm = "";
    left = repoCell + sep1 + paint(branch, C.branch) + sep2 + (cm ? paint(cm, C.commit) : "");
  } else {
    let nm = path.basename(cwd);
    if (availLeft > 1 && visW(nm) > availLeft) nm = truncW(nm, availLeft - 1) + "…";
    left = paint(nm, C.repo);
  }

  // 바(세션·토큰)는 중요정보 → 항상 우측에 보장. 좌측이 넘치면 좌측을 잘라(커밋→브랜치 순) 바를 보호.
  if (availLeft > 0 && visW(left) > availLeft) left = clampW(left, availLeft);

  // 단일 줄: 좌측 텍스트 + (공백 채움) + 우측정렬 바
  const line = align(left, right);

  if (dirty) { pruneCtx(ctxCache, now); writeCache(cache); }
  traceRender(d, line, { left, sessionBar, contextBar, W });

  // reset(\e[0m)으로 감싸 SGR/배경색이 다음 렌더로 새지 않게(JediTerm 등 방어)
  const R = `${E}[0m`;
  // 출력이 OS 파이프로 flush 된 뒤 즉시 종료 → 프로세스가 남아 다음 렌더와 겹치지 않게.
  process.stdout.write(R + clampW(line, W) + R, () => process.exit(0));
})();
