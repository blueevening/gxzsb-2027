#!/usr/bin/env node
/* 本地回归：mathHtml 英语自然语言快路径判定（不 push）。
 * 从 app.js 抽取 isEnglishNaturalText，加载五科题库，遍历全部字符串字段：
 *  1) 英语 fill blanks[].context（含 ____ 占位）必须判 true（bug 修复覆盖）；
 *  2) 非英语学科被判 true 的文本列为“误判候选”，人工确认是否含数学公式；
 *  3) 含 frac/^/_ 数学结构的非英语文本不应被快路径放行。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const REPO = path.join(__dirname, "..");
const APP = path.join(REPO, 'app.js');

const appSrc = fs.readFileSync(APP, 'utf8');
const m = appSrc.match(/function isEnglishNaturalText\(raw\) \{[\s\S]*?\n  \}/);
if (!m) throw new Error('未抽取到 isEnglishNaturalText');
const isEnglishNaturalText = new Function(m[0] + '; return isEnglishNaturalText;')();

global.window = {};
for (const f of ['english-bank.js', 'math-bank.js', 'ee-bank.js', 'c-bank.js', 'net-bank.js']) {
  require(path.join(REPO, f));
}
const Q = window.STUDY_DATA.questions || [];
console.log('题库总数:', Q.length);

function walk(obj, cb, p) {
  if (obj == null) return;
  if (typeof obj === 'string') return cb(obj, p);
  if (Array.isArray(obj)) return obj.forEach((v, i) => walk(v, cb, p + '[' + i + ']'));
  if (typeof obj === 'object') for (const k of Object.keys(obj)) walk(obj[k], cb, p + '.' + k);
}

const bySubj = {};
const falseGuard = [];      // 非英语被判 true
const mathLeak = [];        // 非英语含数学结构却判 true
const enFillMiss = [];      // 英语填空 context 未被保护
let enFillCtx = 0;

for (const q of Q) {
  const subj = q.subject || '?';
  bySubj[subj] = bySubj[subj] || { total: 0, true: 0 };
  // 英语填空 context 专项
  if (subj === '英语' && q.type === 'fill' && Array.isArray(q.blanks)) {
    q.blanks.forEach((b, i) => {
      if (b && typeof b.context === 'string' && b.context.includes('_')) {
        enFillCtx++;
        if (!isEnglishNaturalText(b.context)) enFillMiss.push(`${q.id}#${i + 1}: ${b.context.slice(0, 70)}`);
      }
    });
  }
  walk(q, (text, p) => {
    if (!text || !text.trim()) return;
    bySubj[subj].total++;
    const hit = isEnglishNaturalText(text);
    if (hit) bySubj[subj].true++;
    if (subj !== '英语' && hit) {
      falseGuard.push({ id: q.id, subj, p, snippet: text.replace(/\s+/g, ' ').slice(0, 90) });
      if (/frac\{|\\frac|\^|_[0-9{]/.test(text)) {
        mathLeak.push({ id: q.id, subj, p, snippet: text.replace(/\s+/g, ' ').slice(0, 110) });
      }
    }
  }, 'q');
}

console.log('\n=== 各学科字符串字段判定统计（true=走英语安全渲染）===');
for (const [s, v] of Object.entries(bySubj)) {
  console.log(`  ${s}: ${v.true}/${v.total} = ${(100 * v.true / v.total).toFixed(1)}%`);
}

console.log(`\n=== 英语填空占位 context：${enFillCtx} 条，未保护 ${enFillMiss.length} 条 ===`);
enFillMiss.slice(0, 20).forEach(x => console.log('  MISS ' + x));

console.log(`\n=== 非英语误判候选：${falseGuard.length} 条（前 40）===`);
falseGuard.slice(0, 40).forEach(x => console.log(`  [${x.subj}] ${x.id}${x.p} :: ${x.snippet}`));

console.log(`\n=== 非英语含数学结构却放行：${mathLeak.length} 条 ===`);
mathLeak.slice(0, 30).forEach(x => console.log(`  LEAK [${x.subj}] ${x.id}${x.p} :: ${x.snippet}`));

fs.writeFileSync(path.join(os.tmpdir(), "gxzsb-guard-report.txt"),
  `非英语误判 ${falseGuard.length}\n` + falseGuard.map(x => `[${x.subj}] ${x.id}${x.p} :: ${x.snippet}`).join('\n') +
  `\n\n数学结构泄漏 ${mathLeak.length}\n` + mathLeak.map(x => `[${x.subj}] ${x.id}${x.p} :: ${x.snippet}`).join('\n'));

const fail = enFillMiss.length > 0 || mathLeak.length > 0;
console.log('\n' + (fail ? 'GUARD TEST FAILED（见上）' : 'GUARD TEST PASSED（英语填空全保护、无数学结构泄漏）'));
process.exit(fail ? 1 : 0);
