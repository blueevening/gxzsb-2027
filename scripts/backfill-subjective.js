#!/usr/bin/env node
/*
 * #29 旧主观题结构化评分字段回填（十题一批 · 幂等 · 默认 dry-run）
 *
 * 只在 *-bank.js 行级补「缺失」字段：score / scorePoints / accept。
 *  - 不碰 app.js 判分、不整体序列化 bank、不覆盖已有字段；
 *  - 单行 push({...}); 题目按行内追加；跨行对象 / 定位异常一律跳过并汇总，绝不盲写；
 *  - 复跑幂等：已补齐的题 patch 为空，自动排除；
 *  - --write 前备份目标文件到 /tmp，写后 node --check + 重载题数校验。
 *
 * 用法：
 *   node scripts/backfill-subjective.js --subject 高等数学 --limit 10 --dry-run
 *   node scripts/backfill-subjective.js --subject 高等数学 --limit 10 --write
 *   node scripts/backfill-subjective.js --ids mq4,mq7 --write
 *   node scripts/backfill-subjective.js --all --write        # 全量（不建议一次跑，分批）
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.join(__dirname, "..");
const BANK_BY_SUBJECT = {
  高等数学: "math-bank.js",
  电工电子技术基础: "ee-bank.js",
  "C语言程序设计": "c-bank.js",
  计算机网络基础: "net-bank.js",
};
const ALL_BANK = ["math-bank.js", "ee-bank.js", "c-bank.js", "net-bank.js", "english-bank.js"];
const TARGET_TYPES = ["fill", "calc", "apply"];
const SCORE_MAP = {
  高等数学: { fill: 5, calc: 8, apply: 12 },
  电工电子技术基础: { calc: 12.5 },
  C语言程序设计: { calc: 12.5 },
  计算机网络基础: { calc: 12.5 },
};
const SUP = { "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9" };

function parseArgs(argv) {
  const a = { write: false, all: false, limit: 10, subject: null, ids: null };
  for (let i = 2; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--write") a.write = true;
    else if (t === "--all") a.all = true;
    else if (t === "--dry-run") a.write = false;
    else if (t.startsWith("--limit=")) a.limit = parseInt(t.split("=")[1], 10);
    else if (t === "--limit") a.limit = parseInt(argv[++i], 10);
    else if (t.startsWith("--subject=")) a.subject = t.split("=")[1];
    else if (t === "--subject") a.subject = argv[++i];
    else if (t.startsWith("--ids=")) a.ids = t.split("=")[1].split(",").map((s) => s.trim()).filter(Boolean);
    else if (t === "--ids") a.ids = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
  }
  return a;
}

function loadQuestions() {
  for (const f of ALL_BANK) {
    try { delete require.cache[require.resolve(path.join(REPO, f))]; } catch (e) {}
  }
  global.window = {};
  for (const f of ALL_BANK) require(path.join(REPO, f));
  return global.window.STUDY_DATA.questions;
}

/* 评分要点：优先从已有 steps 清洗（去【前缀】、过滤答案条/纯答案、去重、分步优先、取前 6） */
function cleanPoints(q) {
  const strip = (s) => String(s).replace(/^\s*【[^】]*】\s*/, "").trim();
  const isAnswerOnly = (s) =>
    /^答案[:：]?/.test(s) || /【答案】/.test(s) ||
    /^(填|写|得|结果为?|答案是?)\s*[:：]?\s*[A-Za-z0-9+\-*/^().，,。\s]+$/.test(s) ||
    /^[A-Za-z0-9+\-*/^().，,。\s]{1,12}$/.test(s); // 如 "填2"、"2"、"x³+C" 等纯答案短条
  const isStepRaw = (raw) => /第[一二三四五六七八九十]+步|^[①②③④⑤⑥⑦⑧⑨]/.test(String(raw));
  const toItem = (raw) => ({ text: strip(raw), step: isStepRaw(raw) });
  let items = (Array.isArray(q.steps) && q.steps.length ? q.steps : [])
    .map(toItem)
    .filter((it) => it.text && !isAnswerOnly(it.text));
  const seen = new Set();
  items = items.filter((it) => { if (seen.has(it.text)) return false; seen.add(it.text); return true; });
  if (items.length < 3 && q.analysis) {
    const fromA = String(q.analysis)
      .split(/\n|(?=[①②③④⑤⑥])/)
      .map(toItem)
      .filter((it) => it.text.length >= 6 && !isAnswerOnly(it.text));
    for (const it of fromA) if (!seen.has(it.text)) { seen.add(it.text); items.push(it); }
  }
  // 分步条（原始文本含 第X步/①）优先，秒懂口诀短标题后置
  items.sort((a, b) => Number(b.step) - Number(a.step));
  return items.slice(0, 6).map((it) => it.text);
}

/* accept：保守生成不改变数学含义的符号/空格/全角等价变体（不做语义化简） */
function acceptVariants(ans) {
  const base = [].concat(ans || []).map(String).filter(Boolean);
  const out = new Set();
  for (const a of base) {
    out.add(a);
    const noSpace = a.replace(/\s+/g, "");
    out.add(noSpace);
    const ascii = noSpace.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => "^" + [...m].map((c) => SUP[c]).join(""));
    out.add(ascii);
    const half = a.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\s+/g, "");
    out.add(half);
  }
  return [...out];
}

function buildPatch(q) {
  const patch = {};
  if (q.score == null) {
    const s = (SCORE_MAP[q.subject] || {})[q.type];
    if (s != null) patch.score = s;
  }
  if (!(Array.isArray(q.scorePoints) && q.scorePoints.length)) {
    const p = cleanPoints(q);
    if (p.length) patch.scorePoints = p;
  }
  if (!(Array.isArray(q.accept) && q.accept.length)) {
    const a = acceptVariants(q.answer);
    if (a.length) patch.accept = a;
  }
  return patch;
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/* 在文件行中定位题目 id；返回行号或 -1 */
function findIdLine(lines, id) {
  const patterns = [
    new RegExp('"id"\\s*:\\s*"' + escapeRe(id) + '"'),
    new RegExp("'id'\\s*:\\s*'" + escapeRe(id) + "'"),
    new RegExp("\\bid\\s*:\\s*['\"]" + escapeRe(id) + "['\"]"),
  ];
  for (let i = 0; i < lines.length; i++) {
    for (const re of patterns) if (re.test(lines[i])) return i;
  }
  return -1;
}

/* 判定该行是否为单行 push({...}); 并返回对象闭合 } 的下标；否则 null */
function singleLineCloseIndex(line) {
  if (!/push\s*\(\s*\{/.test(line)) return null;
  const close = line.lastIndexOf("}");
  if (close < 0) return null;
  const tail = line.slice(close + 1);
  if (!/^\s*\)\s*;\s*$/.test(tail)) return null; // 跨行对象 / 异常结尾
  return close;
}

function main() {
  const args = parseArgs(process.argv);
  const Q = loadQuestions();
  console.log(`加载题库 ${Q.length} 题`);

  // #29 白名单：4 科旧主观题，且 scorePoints 与 accept 同时缺失（精确复现审计的 105 道；
  // 已有 accept/scorePoints 的新扩题（如 mf 系列）不在本批，避免无谓扩大 diff）。
  let targets = Q.filter((q) =>
    BANK_BY_SUBJECT[q.subject] && TARGET_TYPES.includes(q.type) &&
    !(Array.isArray(q.scorePoints) && q.scorePoints.length) &&
    !(Array.isArray(q.accept) && q.accept.length)
  );
  if (args.ids && args.ids.length) {
    const set = new Set(args.ids);
    targets = targets.filter((q) => set.has(q.id));
  } else if (args.subject) {
    targets = targets.filter((q) => q.subject === args.subject);
  }
  if (!args.all && !(args.ids && args.ids.length)) targets = targets.slice(0, args.limit);

  // 仅保留确实有缺失字段可补的题（幂等）
  const planned = [];
  for (const q of targets) {
    const patch = buildPatch(q);
    if (Object.keys(patch).length) planned.push({ q, patch });
  }
  console.log(`本批计划回填 ${planned.length} 题（${args.write ? "WRITE" : "DRY-RUN"}）\n`);

  const byFile = new Map();
  const skipped = [];
  for (const { q, patch } of planned) {
    const file = BANK_BY_SUBJECT[q.subject];
    const fp = path.join(REPO, file);
    const src = fs.readFileSync(fp, "utf8");
    const lines = src.split("\n");
    const li = findIdLine(lines, q.id);
    if (li < 0) { skipped.push(`${q.id}: 文件未定位`); continue; }
    const close = singleLineCloseIndex(lines[li]);
    if (close == null) { skipped.push(`${q.id}: 非单行 push，跳过人工处理（${file}:${li + 1}）`); continue; }
    if (!byFile.has(file)) byFile.set(file, { fp, lines, edits: [] });
    byFile.get(file).edits.push({ li, close, id: q.id, patch });
  }

  // 预览
  let shown = 0;
  for (const [file, { edits }] of byFile) {
    for (const e of edits) {
      if (shown++ < 12) {
        console.log(`[${file}:${e.li + 1}] ${e.id} 补字段: ${Object.keys(e.patch).join(", ")}`);
        if (e.patch.scorePoints) console.log(`    scorePoints×${e.patch.scorePoints.length} 首条: ${String(e.patch.scorePoints[0]).slice(0, 60)}`);
        if (e.patch.accept) console.log(`    accept: ${JSON.stringify(e.patch.accept).slice(0, 120)}`);
      }
    }
  }
  if (shown > 12) console.log(`... 其余 ${shown - 12} 题略`);
  if (skipped.length) {
    console.log("\n跳过：");
    skipped.forEach((s) => console.log("  - " + s));
  }

  if (!args.write) {
    console.log("\n[dry-run] 未写文件。确认无误后加 --write 落盘。");
    return;
  }

  // 写回（按文件、行号降序替换，避免偏移）
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (const [file, { fp, lines, edits }] of byFile) {
    const bak = `/tmp/backfill-backup-${path.basename(file)}-${stamp}`;
    fs.copyFileSync(fp, bak);
    edits.sort((a, b) => b.li - a.li);
    for (const e of edits) {
      const line = lines[e.li];
      const fields = Object.entries(e.patch)
        .map(([k, v]) => `"${k}":${JSON.stringify(v)}`)
        .join(",");
      const next = line.slice(0, e.close) + "," + fields + line.slice(e.close);
      lines[e.li] = next;
    }
    fs.writeFileSync(fp, lines.join("\n"));
    console.log(`已写回 ${file}（${edits.length} 题，备份 ${bak}）`);
    try {
      execFileSync(process.execPath, ["--check", fp], { stdio: "pipe" });
      console.log(`  node --check ${file} OK`);
    } catch (err) {
      console.error(`  !! node --check 失败 ${file}：`, err.stderr ? err.stderr.toString().slice(0, 500) : err.message);
      console.error(`  已保留备份，可从 ${bak} 恢复`);
      process.exitCode = 1;
      return;
    }
  }

  // 重载校验题数与字段
  const Q2 = loadQuestions();
  console.log(`\n写后重载题库 ${Q2.length} 题（期望 2391）`);
  if (Q2.length !== 2391) {
    console.error("!! 题数变化，立即检查！");
    process.exitCode = 1;
    return;
  }
  let ok = 0;
  for (const { q, patch } of planned) {
    const now = Q2.find((x) => x.id === q.id);
    if (!now) { console.error(`!! 写后丢失 ${q.id}`); process.exitCode = 1; continue; }
    const good = Object.keys(patch).every((k) => {
      if (k === "scorePoints" || k === "accept") return Array.isArray(now[k]) && now[k].length > 0;
      return now[k] === patch[k];
    });
    if (good) ok++; else { console.error(`!! 字段校验失败 ${q.id}`); process.exitCode = 1; }
  }
  console.log(`字段校验通过 ${ok}/${planned.length}`);
  if (skipped.length) console.log(`另有 ${skipped.length} 题跳过（见上），需人工处理。`);
}

main();
