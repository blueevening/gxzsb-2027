#!/usr/bin/env node
// english-full 模考组卷数据审计（只读，不改数据）。锁定各 section 候选池、single 阅读错配、
// examExclude 现状、fill/translate/write 库存，为 t2 模考校准提供事实依据。
const path = require("path");
const os = require("os");
const REPO = path.join(__dirname, "..");
process.chdir(REPO);
global.window = {};
for (const f of ["english-bank.js","math-bank.js","ee-bank.js","c-bank.js","net-bank.js"]) require(path.resolve(f));
const Q = window.STUDY_DATA.questions;
const en = Q.filter(q => q.subject === "英语");
const cnt = (arr) => arr.length;
const byType = {};
en.forEach(q => { byType[q.type] = (byType[q.type] || 0) + 1; });
console.log("=== 英语题总数", en.length, "按 type ===");
console.log(byType);

const pool = (pred) => en.filter(q => !q.examExclude && pred(q));
const secs = {
  vocab: pool(q => q.type === "single"),
  read:  pool(q => q.type === "reading"),
  fill:  pool(q => q.type === "fill"),
  trans: pool(q => q.type === "translate"),
  write: pool(q => q.type === "write"),
};
console.log("\n=== english-full 各 section 候选池（!examExclude）===");
for (const [k, arr] of Object.entries(secs)) console.log(`  ${k.padEnd(6)} n=${arr.length}`);

// examExclude 现状
const ex = en.filter(q => q.examExclude);
console.log("\n=== 英语 examExclude 题数:", ex.length, "按 type ===");
const exByType = {}; ex.forEach(q => exByType[q.type] = (exByType[q.type]||0)+1); console.log(exByType);

// vocab single 池结构：chapter / knowledgePoint 分布 + 疑似阅读类
const singles = en.filter(q => q.type === "single");
console.log("\n=== 英语 single 总数", singles.length, "（含 examExclude", singles.filter(q=>q.examExclude).length, "）===");
const ch = {};
singles.forEach(q => { const k = q.chapter || "(无chapter)"; ch[k] = (ch[k]||0)+1; });
console.log("chapter 分布:", JSON.stringify(ch, null, 0).slice(0, 1200));
const kp = {};
singles.forEach(q => { const k = (q.knowledgePoint || "(无KP)").slice(0, 24); kp[k] = (kp[k]||0)+1; });
console.log("knowledgePoint top:", Object.entries(kp).sort((a,b)=>b[1]-a[1]).slice(0,15).map(([k,v])=>`${k}:${v}`).join(" | "));
const readLike = singles.filter(q => /阅读|短文|理解|passage|reading/i.test((q.chapter||"")+" "+(q.knowledgePoint||"")+" "+(q.stem||"")) || (q.stem||"").length > 140);
console.log("疑似阅读类 single（章节/KP/题干长）:", readLike.length, "示例:", readLike.slice(0,6).map(q=>q.id+":"+(q.knowledgePoint||q.chapter||"").slice(0,18)).join(" , "));

// fill 结构：q.blanks 题组 vs 普通单空
const fills = en.filter(q => q.type === "fill");
const fillGroup = fills.filter(q => Array.isArray(q.blanks));
const fillPlain = fills.filter(q => !Array.isArray(q.blanks));
console.log("\n=== 英语 fill:", fills.length, " 含 blanks 题组:", fillGroup.length, " 普通单空:", fillPlain.length);
console.log("  blanks 题组示例:", fillGroup.slice(0,5).map(q=>`${q.id}(${q.blanks.length}空)`).join(", "));
console.log("  普通 fill 示例:", fillPlain.slice(0,5).map(q=>q.id).join(", ") || "无");

// reading 题组子题数
const reads = en.filter(q => q.type === "reading");
console.log("\n=== reading 大题:", reads.length, "子题总数:", reads.reduce((a,q)=>a+(q.subQuestions?q.subQuestions.length:0),0),
  "每篇子题数分布:", JSON.stringify(reads.map(q=>q.subQuestions.length)));

// translate / write 库存与形态
const trans = en.filter(q => q.type === "translate");
const writes = en.filter(q => q.type === "write");
console.log("\n=== translate:", trans.length, "示例:", trans.slice(0,6).map(q=>q.id).join(", "));
console.log("=== write:", writes.length, "示例:", writes.slice(0,8).map(q=>q.id+":"+(q.knowledgePoint||"").slice(0,14)).join(" , "));
console.log("write 有 sample:", writes.filter(q=>q.sample).length, "/", writes.length);

// 模拟组卷配额是否够（n: vocab20/read5/fill5/trans8/write2）
console.log("\n=== 配额充足性（!examExclude 池 vs 计划 n）===");
const need = { vocab:20, read:5, fill:5, trans:8, write:2 };
for (const k of Object.keys(need)) console.log(`  ${k.padEnd(6)} 需${need[k]} 有${secs[k].length} ${secs[k].length>=need[k]?"OK":"不足!"}`);

// 数学/专业卷候选池（顺带）
for (const subj of ["高等数学","电工电子技术基础","C语言程序设计","计算机网络基础"]) {
  const qs = Q.filter(q=>q.subject===subj && !q.examExclude);
  const t = {}; qs.forEach(q=>t[q.type]=(t[q.type]||0)+1);
  console.log(`\n[${subj}] 可考 ${qs.length} 按type:`, JSON.stringify(t));
}
