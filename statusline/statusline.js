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
  session: { width: 18, fillBg: 167, emptyBg: 52, fillFg: 255, emptyFg: 255 },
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
  // 세션 바: rate_limits.five_hour (남은 사용량% + 리셋까지 HH:MM)
  let sessionBar = bar(0, "세션: ?", BAR.session);
  const fh = d.rate_limits && d.rate_limits.five_hour;
  if (fh && fh.used_percentage != null) {
    const remain = Math.max(0, 100 - Number(fh.used_percentage));
    const mins = fh.resets_at ? Math.max(0, Math.round((Number(fh.resets_at) * 1000 - Date.now()) / 60000)) : null;
    const txt = mins != null ? `${remain}%/${mins}m` : `${remain}%`;
    sessionBar = bar(remain, `세션: ${txt}`, BAR.session);
  }
  // 컨텍스트 바: 남은% + 남은 토큰(구체 수치)
  let contextBar = bar(0, "토큰: –", BAR.context);
  const cw = d.context_window;
  if (cw && cw.remaining_percentage != null) {
    const r = Number(cw.remaining_percentage);
    const size = Number(cw.context_window_size) || 0;
    let used = 0;
    const u = cw.current_usage;
    if (u && typeof u === "object") used = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
    else if (typeof u === "number") used = u;
    const remTok = size ? (used ? Math.max(0, size - used) : Math.round(size * r / 100)) : null;
    const txt = (remTok != null && size) ? `${fmtTokens(remTok)}/${fmtTokens(size)}` : `${Math.round(r)}%`;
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

  // reset(\e[0m)으로 감싸 SGR/배경색이 다음 렌더로 새지 않게(JediTerm 등 방어)
  const R = `${E}[0m`;
  // 출력이 OS 파이프로 flush 된 뒤 즉시 종료 → 프로세스가 남아 다음 렌더와 겹치지 않게.
  process.stdout.write(R + clampW(line, W) + R, () => process.exit(0));
})();
