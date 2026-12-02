#!/usr/bin/env node
/*
 * 读取提取出的题目 JSON → 生成自包含 A4 打印 HTML（封面 + 目录 + 题卡）。
 * 只读输入 JSON，不触碰题库与应用代码。
 *
 * 用法：
 *   node build-print-html.js [--in <json>] [--out <html>] [--title <标题>]
 *                            [--version <版本>] [--note <封面说明>] [--site <线上地址>]
 * 默认：in=脚本目录/image-questions.json；out=脚本目录/image-questions.html；
 *       version 自动读仓库 package.json；分组按科目自动聚合（专业三科优先）。
 */
const fs = require("fs");
const path = require("path");

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return def;
}

const HERE = __dirname;
const ROOT = path.resolve(arg("root", path.join(HERE, "../..")));
const IN = path.resolve(arg("in", path.join(HERE, "image-questions.json")));
const OUT = path.resolve(arg("out", path.join(HERE, "image-questions.html")));
const TITLE = arg("title", "图片题专项");
const SITE = arg("site", "https://blueevening.github.io/gxzsb-2027/");
let VERSION = arg("version", "");
if (!VERSION) {
  try { VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version; }
  catch (e) { VERSION = "未知"; }
}
const NOTE = arg("note",
  "说明：本 PDF 由 gxzsb-2027 题库数据层只读导出，每题包含题干（内联矢量图 SVG）、选项（单选）、参考答案、主解析，" +
  "以及题库内置的「结构化分步详解」「易错点提醒」「考点 / 难度 / 分值 / 标签」等字段。" +
  "图片为题库原始矢量图，可无损放大；答案与解析以题库当前版本为准。应用题为主观作答，无选项，答案为参考要点。");

const QS = JSON.parse(fs.readFileSync(IN, "utf8"));

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
// 可信 HTML（stem 含 svg/标签）原样；纯文本转义并保留换行
function rich(s) {
  if (s == null) return "";
  s = String(s);
  if (/<\/?[a-zA-Z][^>]*>/.test(s)) return s;
  return esc(s).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>");
}
function plainText(s) {
  return String(s || "")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|tr|h\d|pre|td|th)>/gi, " ")
    // 仅移除标签名以字母开头的真标签，保留代码文本中的 <=、< 等比较符
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/\s+/g, " ").trim();
}
// 目录摘要：代码题给足长度完整展示，普通题按标点边界截断，避免在代码 token 中间硬切
function tocSummary(s) {
  const t = plainText(s);
  const isCode = /for\s*\(|int\s+|printf|void\s+swap|swap\s*\(/.test(t);
  const max = isCode ? 130 : 54;
  if (t.length <= max) return t;
  let cut = t.slice(0, max);
  const m = cut.match(/^[\s\S]*[；;，,。、]/);
  if (m && m[0].length >= max * 0.55) cut = m[0];
  return cut.replace(/[\s，,；;。、]+$/, "") + "…";
}
const idNum = (id) => { const m = String(id).match(/(\d+)\s*$/); return m ? +m[1] : 0; };
const sortQ = (a, b) => {
  const ta = a.type === "single" ? 0 : 1, tb = b.type === "single" ? 0 : 1;
  if (ta !== tb) return ta - tb;
  return idNum(a.id) - idNum(b.id) || String(a.id).localeCompare(String(b.id));
};

// 按科目自动分组：专业三科优先，其余按出现顺序追加
const PREFERRED = ["电工电子技术基础", "计算机网络基础", "C语言程序设计", "高等数学", "英语"];
const CN = ["一", "二", "三", "四", "五", "六", "七", "八"];
const present = [...new Set(QS.map((q) => q.subject).filter(Boolean))];
const ordered = [...PREFERRED.filter((s) => present.includes(s)), ...present.filter((s) => !PREFERRED.includes(s))];
const groups = ordered.map((key, i) => ({
  key,
  title: `第${CN[i] || (i + 1)}部分　${key}`,
  list: QS.filter((q) => q.subject === key).sort(sortQ),
}));
const total = QS.length;
const count = (pred) => QS.filter(pred).length;
const stat = {
  single: count((q) => q.type === "single"),
  apply: count((q) => q.type === "apply"),
};

function optBlock(q) {
  if (!Array.isArray(q.options) || !q.options.length) return "";
  const letters = ["A", "B", "C", "D", "E", "F"];
  const lis = q.options.map((o, i) =>
    `<li><span class="opt-key">${letters[i] || i + 1}</span><span class="opt-text">${rich(o)}</span></li>`).join("");
  return `<ol class="q-opts">${lis}</ol>`;
}
function stepsBlock(q) {
  if (!Array.isArray(q.steps) || !q.steps.length) return "";
  const lis = q.steps.map((s) => `<li>${rich(s)}</li>`).join("");
  return `<div class="sub-block steps"><div class="sub-title">▸ 结构化分步详解</div><ol class="steps-ol">${lis}</ol></div>`;
}
function pitfallsBlock(q) {
  if (!Array.isArray(q.pitfalls) || !q.pitfalls.length) return "";
  const lis = q.pitfalls.map((s) => `<li>${rich(s)}</li>`).join("");
  return `<div class="sub-block pitfalls"><div class="sub-title">▸ 易错点提醒</div><ul class="pit-ul">${lis}</ul></div>`;
}
function acceptBlock(q) {
  if (!Array.isArray(q.accept) || !q.accept.length) return "";
  return `<div class="q-accept"><span class="lab">可接受答案：</span>${q.accept.map((a) => `<code>${esc(a)}</code>`).join("　")}</div>`;
}
function card(q, idx) {
  const meta = [
    q.subject, q.typeLabel || q.type, q.difficultyLabel ? `难度·${q.difficultyLabel}` : "",
    q.score != null ? `分值 ${q.score}` : "", q.knowledgePoint ? `考点·${q.knowledgePoint}` : "",
  ].filter(Boolean).map(esc).join("　·　");
  const tags = Array.isArray(q.tags) && q.tags.length
    ? `<div class="q-tags">${q.tags.map((t) => `<span class="tag">#${esc(t)}</span>`).join("")}</div>` : "";
  return `
  <section class="q-card" id="${esc(q.id)}">
    <div class="q-head">
      <span class="q-no">第 ${idx} 题</span>
      <span class="q-id">${esc(q.id)}</span>
      <span class="q-meta">${meta}</span>
    </div>
    <div class="q-stem">${rich(q.stem)}</div>
    ${optBlock(q)}
    <div class="q-answer"><span class="lab">【答案】</span><span class="ans-text">${rich(q.answer)}</span></div>
    ${acceptBlock(q)}
    <div class="q-analysis">
      <div class="sub-title main-ana">【解析】</div>
      <div class="ana-body">${rich(q.analysis)}</div>
      ${stepsBlock(q)}
      ${pitfallsBlock(q)}
    </div>
    ${tags}
  </section>`;
}

const toc = groups.map((g) => `
  <div class="toc-group">
    <div class="toc-gtitle">${g.title}（${g.list.length} 题）</div>
    ${g.list.map((q, i) => `<div class="toc-item"><span class="toc-idx">${i + 1}.</span><span class="toc-id">${esc(q.id)}</span><span class="toc-kp">${esc(q.knowledgePoint || "")}</span><span class="toc-sum">${esc(tocSummary(q.stem))}</span></div>`).join("")}
  </div>`).join("");

const body = groups.map((g) => `
  <div class="group-title"><span class="gt-bar"></span>${g.title}（${g.list.length} 题）</div>
  ${g.list.map((q, i) => card(q, i + 1)).join("\n")}
`).join("\n");

const groupStat = groups.map((g) => `${esc(g.key)} ${g.list.length}`).join(" · ");

const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>${esc(TITLE)} ${total} 道（题目·答案·解析）</title>
<style>
  @page { size: A4; margin: 15mm 14mm 18mm; }
  * { box-sizing: border-box; }
  body { font-family: "Noto Sans CJK SC","Noto Sans CJK HK","Droid Sans Fallback","WenQuanYi Zen Hei","Microsoft YaHei",sans-serif;
    color:#1f2937; font-size:10.5pt; line-height:1.7; margin:0; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  .cover { text-align:center; padding:34mm 8mm 10mm; break-after:page; }
  .cover .kicker { letter-spacing:4px; color:#2563eb; font-size:11pt; font-weight:700; }
  .cover h1 { font-size:27pt; margin:14px 0 6px; color:#0f172a; letter-spacing:1px; }
  .cover .sub { font-size:12pt; color:#475569; margin-bottom:22px; }
  .cover .info-card { display:inline-block; text-align:left; border:1px solid #dbe3ef; border-radius:12px; padding:16px 26px; background:#f8fafc; font-size:10.5pt; line-height:2; }
  .cover .info-card b { color:#1d4ed8; }
  .cover .note { margin:26px auto 0; max-width:150mm; color:#64748b; font-size:9.5pt; line-height:1.8; text-align:left; background:#f1f5f9; border-radius:10px; padding:12px 18px; }
  .toc { break-before:page; }
  .toc h2 { font-size:16pt; color:#0f172a; border-bottom:2px solid #2563eb; padding-bottom:6px; margin:0 0 12px; }
  .toc-group { margin-bottom:14px; }
  .toc-gtitle { font-weight:700; color:#1d4ed8; font-size:11pt; margin:10px 0 6px; }
  .toc-item { display:flex; gap:8px; font-size:8.8pt; line-height:1.55; padding:2px 0; border-bottom:1px dotted #e2e8f0; }
  .toc-idx { color:#94a3b8; min-width:18px; }
  .toc-id { color:#334155; font-family:ui-monospace,Menlo,Consolas,monospace; min-width:96px; font-weight:700; }
  .toc-kp { color:#0f766e; min-width:84px; }
  .toc-sum { color:#64748b; flex:1; }
  .group-title { break-after:avoid; display:flex; align-items:center; gap:10px; font-size:15pt; font-weight:800; color:#0f172a; margin:18px 0 10px; padding:8px 14px; background:linear-gradient(90deg,#eaf2ff,#f8fafc); border-radius:8px; }
  .gt-bar { width:6px; height:20px; background:#2563eb; border-radius:3px; display:inline-block; }
  .q-card { border:1px solid #e2e8f0; border-radius:10px; padding:13px 16px 12px; margin:12px 0; background:#fff; }
  .q-head { display:flex; align-items:center; flex-wrap:wrap; gap:8px; break-after:avoid; margin-bottom:8px; }
  .q-no { background:#2563eb; color:#fff; font-weight:700; font-size:9.5pt; padding:2px 10px; border-radius:6px; }
  .q-id { font-family:ui-monospace,Menlo,Consolas,monospace; font-size:9pt; color:#1d4ed8; font-weight:700; background:#eff6ff; padding:2px 8px; border-radius:6px; }
  .q-meta { font-size:8.8pt; color:#64748b; }
  .q-stem { font-size:10.8pt; line-height:1.75; }
  .q-stem svg { display:block; max-width:100%; height:auto; margin:10px auto; break-inside:avoid; }
  .q-opts { list-style:none; margin:10px 0 4px; padding:0; }
  .q-opts li { display:flex; gap:10px; align-items:flex-start; padding:5px 10px; margin:4px 0; background:#f8fafc; border:1px solid #eef2f7; border-radius:7px; break-inside:avoid; }
  .opt-key { flex:0 0 22px; height:22px; line-height:22px; text-align:center; background:#e2e8f0; color:#334155; border-radius:50%; font-weight:700; font-size:9pt; }
  .opt-text { flex:1; }
  .q-answer { margin-top:10px; padding:9px 14px; background:#f0fdf4; border-left:4px solid #16a34a; border-radius:7px; font-size:10.8pt; break-inside:avoid; }
  .q-answer .lab { color:#15803d; font-weight:800; margin-right:6px; }
  .ans-text { color:#14532d; font-weight:700; }
  .q-accept { margin-top:6px; font-size:9pt; color:#475569; }
  .q-accept code { background:#f1f5f9; padding:1px 6px; border-radius:4px; margin-right:6px; font-size:8.8pt; }
  .q-analysis { margin-top:10px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:9px; padding:10px 14px; }
  .sub-title { font-weight:800; color:#1e40af; font-size:10pt; margin:4px 0 5px; break-after:avoid; }
  .main-ana { font-size:10.5pt; }
  .ana-body { white-space:normal; }
  .sub-block { margin-top:9px; padding-top:8px; border-top:1px dashed #cbd5e1; }
  .steps-ol { margin:4px 0 0; padding-left:22px; }
  .steps-ol li { margin:4px 0; }
  .pitfalls { background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:8px 12px; }
  .pitfalls .sub-title { color:#b91c1c; }
  .pit-ul { margin:4px 0 0; padding-left:20px; }
  .pit-ul li { margin:3px 0; color:#7f1d1d; }
  .q-tags { margin-top:9px; }
  .tag { display:inline-block; font-size:8.5pt; color:#0f766e; background:#f0fdfa; border:1px solid #99f6e4; border-radius:20px; padding:1px 9px; margin-right:6px; }
  .q-card, .q-analysis, .q-opts li { break-inside:auto; }
</style></head>
<body>
  <section class="cover">
    <div class="kicker">GXZSB-2027 广西专升本备考 · 专项资料</div>
    <h1>${esc(TITLE)} ${total} 道</h1>
    <div class="sub">题目 · 选项 · 答案 · 解析（含结构化分步与易错提醒）</div>
    <div class="info-card">
      题量合计：<b>${total}</b> 道（${esc(groupStat)}）<br>
      题型构成：单选 <b>${stat.single}</b> 道 · 应用 <b>${stat.apply}</b> 道<br>
      数据版本：<b>V${esc(VERSION)}</b><br>
      资料来源：gxzsb-2027 题库（线上 ${esc(SITE)}）
    </div>
    <div class="note">${esc(NOTE)}</div>
  </section>
  <nav class="toc">
    <h2>题目清单（按科目分组）</h2>
    ${toc}
  </nav>
  ${body}
</body></html>`;

fs.writeFileSync(OUT, html);
console.log("HTML written:", OUT, fs.statSync(OUT).size, "bytes; cards:", QS.length);
console.log("groups:", groups.map((g) => `${g.key}=${g.list.length}`).join(", "));
