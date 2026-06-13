#!/usr/bin/env node
// Claude Code statusLine — 단일 standalone (ccstatusline 불필요)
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
// 부모 프로세스를 거슬러 올라가 controlling TTY 를 찾아 stty 로 실제 폭 조회(ccstatusline 방식).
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
const C = { repo: 37, branch: 170, commit: 250, changes: 179, name: 222, dim: 244 };
const paint = (s, fg) => `${E}[1;38;5;${fg}m${s}${E}[0m`;
const osc8 = (uri, text) => `${E}]8;;file://${uri}${E}\\${text}${E}]8;;${E}\\`;
const BAR = {
  context: { width: 12, fillBg: 24, emptyBg: 236, fillFg: 255, emptyFg: 250 }, // 파랑
  session: { width: 18, fillBg: 22, emptyBg: 236, fillFg: 255, emptyFg: 250 }, // 초록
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
  const t = text.length > w ? text.slice(0, w) : text;
  const pad = w - t.length, left = Math.floor(pad / 2);
  const cells = (" ".repeat(left) + t + " ".repeat(pad - left)).split("");
  const fill = Math.round((p / 100) * w);
  let out = "";
  for (let i = 0; i < w; i++) {
    const bg = i < fill ? st.fillBg : st.emptyBg, fg = i < fill ? st.fillFg : st.emptyFg;
    out += `${E}[48;5;${bg}m${E}[38;5;${fg}m${cells[i]}`;
  }
  return out + `${E}[0m`;
}
function countdown(msLeft) {
  const m = Math.max(0, Math.round(msLeft / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60}m` : `${m}m`;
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

  // ── 줄1: 레포 / 브랜치 / 커밋  ……  변경 ──
  let line1;
  if (inGit) {
    const { root, name } = repoInfo(cwd, git);
    const branch = git("branch --show-current") || git("rev-parse --short HEAD") || "";
    const commitFull = git("log -1 --pretty=%s") || "";
    const { ins, del } = changeCounts(cwd, git);
    const right = paint(`(+${ins},-${del})`, C.changes);
    const sep1 = "   ", sep2 = "  ";
    const repoCell = osc8(root, paint(name, C.repo));
    const fixed = visW(name) + sep1.length + visW(branch) + sep2.length;
    const avail = W - visW(right) - fixed - 1;
    let commit = commitFull;
    if (avail > 1 && visW(commit) > avail) commit = truncW(commit, avail - 1) + "…";
    else if (avail <= 1) commit = "";
    const left = repoCell + sep1 + paint(branch, C.branch) + sep2 + (commit ? paint(commit, C.commit) : "");
    line1 = align(left, right);
  } else {
    line1 = paint(path.basename(cwd), C.repo);
  }

  // ── 줄2: 세션명  ……  [세션바] [컨텍스트바] ──
  // 세션 바: rate_limits.five_hour (사용량/리셋)
  let sessionBar = bar(0, "?", BAR.session);
  const fh = d.rate_limits && d.rate_limits.five_hour;
  if (fh && fh.used_percentage != null) {
    const remain = Math.max(0, 100 - Number(fh.used_percentage));
    const cd = fh.resets_at ? " " + countdown(Number(fh.resets_at) * 1000 - Date.now()) : "";
    sessionBar = bar(remain, `${remain}%${cd}`, BAR.session);
  }
  // 컨텍스트 바: context_window.remaining_percentage
  let contextBar = bar(0, "?", BAR.context);
  const cw = d.context_window;
  if (cw && cw.remaining_percentage != null) {
    const r = Number(cw.remaining_percentage);
    contextBar = bar(r, `${Math.round(r)}%`, BAR.context);
  }
  const right2 = sessionBar + "  " + contextBar;
  let namePlain = d.session_name || "";
  const availName = W - visW(right2) - 1;
  if (availName > 1 && visW(namePlain) > availName) namePlain = truncW(namePlain, availName - 1) + "…";
  const left2 = namePlain ? paint(namePlain, C.name) : "";
  const line2 = align(left2, right2);

  process.stdout.write(line1 + "\n" + line2);
})();
