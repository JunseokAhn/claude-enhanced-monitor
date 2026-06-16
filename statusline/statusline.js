#!/usr/bin/env node
// Claude Code statusLine — 단일 standalone 스크립트
// 입력: statusLine JSON(stdin) + COLUMNS(env, 터미널 폭)
// 줄1:  레포명(클릭링크)   브랜치  커밋명            ……            (커밋 시 바뀔 +I,-D)
// 줄2:  세션명             ……   [세션 남은%·리셋]  [컨텍스트 남은%]   (막대 위 텍스트)
//
// 데이터 출처(전부 stdin):
//   context_window.remaining_percentage  → 컨텍스트 남은%(윈도우 크기 자동: 200k/1M 반영)
//   rate_limits.five_hour.{used_percentage,resets_at} → 세션 사용량/리셋시각
//   session_name                          → 세션명(/rename·자동 제목 즉시 반영)
//   cwd, model                            → git/경로
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const E = "\u001b";
const RIGHT_MARGIN = 4; // Claude 상태줄이 우측에 안 쓰는 칸 수(딱 맞는 값). 잘리면 늘리고, 빈공간 크면 줄이기.

// 터미널 실제 폭: COLUMNS 는 리사이즈 후 stale 일 수 있어 신뢰 불가.
// 부모 프로세스를 거슬러 올라가 controlling TTY 를 찾아 stty 로 실제 폭 조회.
function shCap(cmd) {
  try { return require("child_process").execSync(cmd, { encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim(); }
  catch { return ""; }
}
function ttyCols(tty) {
  const dev = tty.startsWith("/") ? tty : "/dev/" + tty;
  const c = parseInt((shCap(`stty -f ${dev} size`).split(/\s+/)[1] || ""), 10);
  return c > 0 ? c : 0;
}
function detectWidth() {
  let pid = process.pid;
  for (let i = 0; i < 8; i++) {
    const pp = parseInt(shCap(`ps -o ppid= -p ${pid}`), 10);
    if (!pp || pp <= 1) break;
    pid = pp;
    const tty = shCap(`ps -o tty= -p ${pid}`);
    if (!tty || tty === "??" || tty === "-") continue;
    const c = ttyCols(tty);
    if (c) return c;
  }
  const env = parseInt(process.env.COLUMNS || "", 10);
  if (env > 0) return env;
  const t = parseInt(shCap("tput cols"), 10);
  return t > 0 ? t : 80;
}
const W = Math.max(20, detectWidth() - RIGHT_MARGIN);

// ── 색/스타일 ────────────────────────────────────────────────
const C = { repo: 37, branch: 170, commit: 238, changes: 179, name: 130, dim: 244 };
const paint = (s, fg) => `${E}[1;38;5;${fg}m${s}${E}[0m`;
// JediTerm(IntelliJ) 등 OSC8 미지원 터미널에선 링크 생략(파싱 깨져 색 누수되는 것 방지)
const OSC8_OK = !/jediterm|jetbrains/i.test((process.env.TERMINAL_EMULATOR || "") + " " + (process.env.TERM_PROGRAM || ""));
const osc8 = (uri, text) => OSC8_OK ? `${E}]8;;file://${uri}${E}\\${text}${E}]8;;${E}\\` : text;
const BAR = {
  // 진행률 = 배경색 채움(채운 칸=fillBg, 빈 칸=emptyBg), 글씨는 흰색 균일
  context: { width: 16, fillBg: 68, emptyBg: 18, fillFg: 255, emptyFg: 255 },
  session: { width: 18, fillBg: 167, emptyBg: 52, fillFg: 255, emptyFg: 255 },
};

// ── 폭 계산(ANSI/OSC8 제거 + CJK 2칸) ────────────────────────
const STRIP = /\u001b\[[0-9;]*m|\u001b\]8;;[^\u001b]*\u001b\\/g;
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
  return gap < 1 ? left + " " + right : left + " ".repeat(gap) + right;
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
function changeCounts(cwd, git) {
  let ins = 0, del = 0;
  const stat = git("diff HEAD --shortstat") || git("diff --shortstat") || "";
  let m = stat.match(/(\d+) insertion/); if (m) ins += +m[1];
  m = stat.match(/(\d+) deletion/); if (m) del += +m[1];
  const others = git("ls-files --others --exclude-standard");
  if (others) for (const f of others.split("\n")) {
    if (!f) continue;
    try {
      const fp = path.join(cwd, f);
      if (fs.statSync(fp).size > 512 * 1024) continue;
      const c = fs.readFileSync(fp, "utf8");
      if (c.length) ins += c.split("\n").length - (c.endsWith("\n") ? 1 : 0);
    } catch {}
  }
  return { ins, del };
}

// ── 입력 ─────────────────────────────────────────────────────
function readStdin() {
  return new Promise((res) => {
    let raw = ""; process.stdin.on("data", d => raw += d);
    process.stdin.on("end", () => res(raw)); setTimeout(() => res(raw), 400);
  });
}

(async () => {
  let d = {};
  try { d = JSON.parse(await readStdin()); } catch {}
  const cwd = d.cwd || (d.workspace && d.workspace.current_dir) || process.cwd();
  const git = makeGit(cwd);
  const inGit = git("rev-parse --is-inside-work-tree") === "true";

  // ── git 정보(공통) ──
  let repoCell = "", repoName = "", branch = "", commit = "", changesStr = "";
  if (inGit) {
    const { root, name } = repoInfo(cwd, git);
    repoName = name;
    repoCell = osc8(root, paint(name, C.repo));
    branch = git("branch --show-current") || git("rev-parse --short HEAD") || "";
    commit = git("log -1 --pretty=%s") || "";
    const { ins, del } = changeCounts(cwd, git);
    changesStr = `(+${ins},-${del})`;
  }

  // ── 레포줄(아래): 레포 브랜치 커밋(남은 폭 채움) ──
  let line1;
  if (inGit) {
    const sep1 = " ", sep2 = " ";
    const fixed = visW(repoName) + sep1.length + visW(branch) + sep2.length;
    const avail = W - fixed - 1;
    let cm = commit;
    if (avail > 1 && visW(cm) > avail) cm = truncW(cm, avail - 1) + "…";
    else if (avail <= 1) cm = "";
    line1 = repoCell + sep1 + paint(branch, C.branch) + sep2 + (cm ? paint(cm, C.commit) : "");
  } else {
    line1 = paint(path.basename(cwd), C.repo);
  }

  // ── 줄2: 세션명  ……  [변경] [세션바] [컨텍스트바] ──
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
  let contextBar = bar(0, "토큰: ?", BAR.context);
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
  }
  const right2 = sessionBar + "  " + contextBar;

  // 좌측 = 세션명 + (공간되면 git status). 공간 부족하면 status 가 가장 먼저 사라지고, 그래도 부족하면 세션명 …
  const availLeft = W - visW(right2) - 1;
  const realName = d.session_name || "";
  const GAP = 1; // 세션명과 status 사이 간격
  let left2;
  if (realName) {
    let nm = realName;
    if (changesStr && visW(nm) + GAP + visW(changesStr) <= availLeft) {
      left2 = paint(nm, C.name) + " ".repeat(GAP) + paint(changesStr, C.changes);
    } else {
      if (availLeft > 1 && visW(nm) > availLeft) nm = truncW(nm, availLeft - 1) + "…";
      left2 = paint(nm, C.name);
    }
  } else if (changesStr && visW(changesStr) <= availLeft) {
    left2 = paint(changesStr, C.changes); // 세션명 없으면 status 가 좌측을 채움
  } else {
    left2 = ""; // 세션명·status 둘 다 없으면 비움
  }
  const line2 = align(left2, right2);

  // 줄 위치 교체: 세션/지표 줄을 위로, 레포/git 줄을 아래로
  // 각 줄을 reset(\e[0m)으로 감싸 SGR/배경색이 다음 렌더로 새지 않게(JediTerm 등 방어)
  const R = `${E}[0m`;
  process.stdout.write(R + line2 + R + "\n" + R + line1 + R);
})();
