#!/usr/bin/env node
/* 题库答案-解析字母一致性审计（只读，不改数据）。
 * 背景：选择题 answer 存选项全文，UI 按 options 顺序显示 A/B/C/D；选项重排后，
 * hint【结论】/analysis【答案】/steps【答案】里的字母可能未同步，导致解析误导甚至
 * answer 字段本身错误（正确作答被判错）。本脚本静态比对四字段声明字母。
 *
 * 判定：
 *  - correctLetter = answer 在 options 中的索引字母（answer 不在选项中为 P0，lint-bank 亦拦）；
 *  - hint/analysis/steps 中显式选项位置字母（强格式：A. /（A）/选项 A/故选 A/【结论】A）；
 *  - 任一字段与 correctLetter 不一致，或三字段彼此不一致 → 冲突，退出码 1。
 * 排除误报：答案文本首字母（Although→A）、公式常数 C、MAC 中的 C、括号内多字母枚举
 * （电极 B、E、C）、以及“声明字母等于 answer 文本内容”（如 answer="C" 常数、"C类"）。
 * 用法：node scripts/audit-answer-consistency.js   （有冲突 exit 1）
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const ctx = { window: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(ctx);
["all-bank.js", "math-bank.js", "english-bank.js", "ee-bank.js", "c-bank.js", "net-bank.js"]
  .forEach((f) => vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f, timeout: 60000 }));
const Q = ctx.window.STUDY_DATA.questions;
const CHOICE = new Set(["single", "choice"]);

function answerLetter(q) {
  const opts = Array.isArray(q.options) ? q.options : [];
  const ai = opts.indexOf(q.answer);
  if (ai >= 0) return "ABCD"[ai];
  if (/^[A-Da-d]$/.test(String(q.answer == null ? "" : q.answer).trim())) return String(q.answer).trim().toUpperCase();
  return null;
}

// 从单个字段文本提取“最终选项位置字母”。answerText 用于豁免“答案内容字母”歧义。
function declaredLetter(text, answerText) {
  if (!text) return null;
  let s = String(text);
  // 移除括号内 >=2 个 A-D 字母的枚举片段（电极 “（B、E、C）” 等），避免误判为选项
  s = s.replace(/[（(][^（）()]*?[A-Da-d][^（）()]*?[)）]/g, (m) => {
    const n = (m.match(/[A-Da-d]/g) || []).length;
    return n >= 2 ? "（枚举）" : m;
  });
  const isContentLetter = (L) => {
    if (answerText == null) return false;
    const a = String(answerText).replace(/\s+/g, "").toUpperCase();
    return a === L || a.startsWith(L); // answer="C" 常数 / "C类" 等内容字母
  };
  const guideRe = /(?<![A-Za-z])(?:对应选项|选项|故选|应选|正确选项为|答案为|本题选|故答案为|正确答案为)\s*[:：]?\s*([A-D])(?![A-Za-z])/g;
  const parenRe = /[（(]\s*([A-D])\s*[)）]/g;
  const leadPunctRe = /^\s*[（(]?\s*([A-D])\s*[)）.、．:：]/;
  const leadPureRe = /^\s*([A-D])(?![A-Za-z])(?=\s*[.、．:：)）]|【|$)/;

  // 1) 优先在【答案】/【结论】块内提取（块截断到下一个【，天然排除【易错】区）
  for (const mark of ["【答案】", "【结论】"]) {
    const i = s.indexOf(mark);
    if (i < 0) continue;
    const seg = s.slice(i + mark.length, i + mark.length + 200).split(/【/)[0];
    let m, last = null;
    guideRe.lastIndex = 0;
    while ((m = guideRe.exec(seg))) last = m[1].toUpperCase();
    if (last) return last;
    parenRe.lastIndex = 0;
    last = null;
    while ((m = parenRe.exec(seg))) last = m[1].toUpperCase();
    if (last) return last;
    m = seg.match(leadPunctRe);
    if (m) return m[1].toUpperCase();
    m = seg.match(leadPureRe);
    if (m && !isContentLetter(m[1].toUpperCase())) return m[1].toUpperCase();
  }
  // 2) 全文结论引导词兜底（不含裸“选项”，避免易错分析区干扰）
  const re = /(?<![A-Za-z])(?:故选|应选|正确选项为|答案为|本题选|故答案为|正确答案为)\s*[:：]?\s*([A-D])(?![A-Za-z])/g;
  let m, last = null;
  while ((m = re.exec(s))) last = m[1].toUpperCase();
  return last;
}

let checked = 0;
const conflicts = [];
const p0 = [];
Q.forEach((q) => {
  if (!CHOICE.has(q.type) || !Array.isArray(q.options) || !q.options.length) return;
  checked++;
  const correct = answerLetter(q);
  if (q.options.indexOf(q.answer) === -1) p0.push(`${q.id} answer 不在选项中: ${JSON.stringify(q.answer)}`);
  const h = declaredLetter(q.hint, q.answer);
  const a = declaredLetter(q.analysis, q.answer);
  const st = declaredLetter(Array.isArray(q.steps) ? q.steps.join("\n") : q.steps, q.answer);
  const fields = { hint: h, analysis: a, steps: st };
  const bad = [];
  if (correct) {
    for (const [k, v] of Object.entries(fields)) if (v && v !== correct) bad.push(`${k}=${v}`);
  }
  const cross = new Set([h, a, st].filter(Boolean));
  if (bad.length || cross.size > 1) {
    conflicts.push({ id: q.id, subj: q.subject, correct, answer: q.answer, fields, bad: bad.join(","), cross: cross.size > 1 });
  }
});

console.log(`选择题/单选题共 ${checked} 道；答案-解析字母一致性审计`);
if (p0.length) {
  console.log(`\nP0 answer 不在选项（${p0.length}）：`);
  p0.forEach((x) => console.log("  " + x));
}
if (conflicts.length) {
  console.log(`\n冲突 ${conflicts.length} 道：`);
  conflicts.forEach((c) => {
    console.log(`  [${c.id}](${c.subj}) correct=${c.correct || "?"} answer=${String(c.answer).slice(0, 24)} ` +
      `hint=${c.fields.hint || "-"} analysis=${c.fields.analysis || "-"} steps=${c.fields.steps || "-"}` +
      (c.bad ? `  ← 不一致: ${c.bad}` : "") + (c.cross ? "  ← 解析字段彼此不一致" : ""));
  });
  console.log("\nAUDIT FAILED：存在答案/解析字母不一致，请人工核对 answer 字段与 hint/analysis/steps。");
  process.exit(1);
}
console.log("AUDIT PASSED：所有选择题 answer 与 hint/analysis/steps 显式字母声明一致（无显式字母的字段跳过）。");
process.exit(0);
