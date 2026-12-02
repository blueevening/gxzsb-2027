#!/usr/bin/env node
// mathHtml 占位符保护 + 数学下标/分数回归（输出级，从 app.js 抽取纯函数链，不依赖 DOM）。
// 目的：修复“填空占位 ______ 末尾 _ 跳过空白吞掉后续首字母（_a/_t 被包成 <sub> 变小下沉）”，
// 同时保证数学单下划线下标 x_i / R_1 / ∫_a^b 与横排分数 1/2 仍正常转换。
const fs = require("fs");
const path = require("path");
const REPO = path.join(__dirname, "..");
const src = fs.readFileSync(REPO + "/app.js", "utf8");
const start = src.indexOf("  function escKeep(s)");
const end = src.indexOf("  function renderMathLine(expr)");
if (start < 0 || end < 0) { console.error("抽取失败", start, end); process.exit(2); }
const block = src.slice(start, end);
const mathHtml = new Function(block + "; return { mathHtml };")().mathHtml;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? " :: " + extra : "")); }
}
const noSub = (h) => !/<sub/i.test(h);
const noSup = (h) => !/<sup/i.test(h);

// 1) 英语纯文本题干/填空 context（截图原句）
let h = mathHtml("This classification means workers have no ________ and little legal protection.");
check("英语填空占位无 <sub>、and 完整、下划线还原", noSub(h) && h.includes("________ and little legal protection") && !h.includes("\u0001"), h);

// 2) 中文解析里引用英文占位句（scan 报告的 1199 条残留形态）
h = mathHtml("【审题】题干：Please fill ______ the form before submission.");
check("中文解析内嵌英文占位无 <sub>、______ the form 完整", noSub(h) && h.includes("______ the form") && !h.includes("BLANK"), h);

// 3) 数学单下划线下标 + 上标必须保留
h = mathHtml("x_i + R_1 = ∫_a^b f(x)");
check("数学下标 x_i/R_1/∫_a 仍转 <sub>（≥3）", (h.match(/<sub/g) || []).length >= 3, h);
check("数学上标 ^b 仍转 <sup>（≥1）", (h.match(/<sup/g) || []).length >= 1, h);

// 4) 占位与后续单词无空格粘连（______and）也不吞字母
h = mathHtml("have no ________and little");
check("占位后无空格粘连也不吞首字母", noSub(h) && h.includes("________and"), h);

// 5) 英语纯文本里的斜杠短语不被误转分数
h = mathHtml("TCP/IP and input/output are common");
check("英语斜杠短语 TCP/IP、input/output 不转 frac", !h.includes('class="frac"') && noSub(h), h);

// 6) 数学横排分数仍转上下分式
h = mathHtml("1/2 + 3/4");
check("数学 1/2、3/4 仍转 frac", (h.match(/class="frac"/g) || []).length >= 2, h);

// 7) C 代码选项：> < 正确转义，无下标/上标
h = mathHtml("int max(int a, int b) { return a > b ? a : b; }");
check("C 代码 > 转义为 &gt;、无 sub/sup", h.includes("&gt; b") && noSub(h) && noSup(h), h);

// 8) 单下划线占位（后接空格/标点）兜底保护；数学紧邻下标不受影响
h = mathHtml("choose the correct answer _ and submit.");
check("单下划线占位后接空格被保护", noSub(h) && h.includes("answer _ and"), h);
h = mathHtml("R_1+R_2");
check("数学 R_1/R_2 紧邻下标保留", (h.match(/<sub/g) || []).length >= 2, h);

// 9) 安全片段 <br>/<svg> 仍还原
h = mathHtml("line1<br>line2");
check("<br> 安全片段保留", h.includes("<br>"), h);

console.log("\n" + (fail === 0 ? `MATHHTML BLANK TEST PASSED（${pass} 项）` : `MATHHTML BLANK TEST FAILED（${fail} 项失败）`));
process.exit(fail ? 1 : 0);
