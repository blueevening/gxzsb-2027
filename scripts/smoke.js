/* 基线 smoke + T1–T8 缺陷修复回归（不依赖浏览器） */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
let failed = 0;
function ok(cond, msg) {
  if (cond) console.log("  OK  " + msg);
  else {
    console.log("  FAIL " + msg);
    failed++;
  }
}

console.log("[1] 语法检查（运行时全部脚本；科目题库语法错误会静默整科丢题，必须覆盖）");
["app.js", "boot.js", "sb-config.js", "all-bank.js", "math-bank.js", "english-bank.js", "ee-bank.js", "c-bank.js", "net-bank.js", "english-extra.js", "wordbook.js", "formula-book.js", "all-learn.js", "learn-book-2027.js", "exam-plans-v2.js", "kp-detail.js", "syllabus.js"].forEach((f) => {
  try {
    new vm.Script(fs.readFileSync(path.join(root, f), "utf8"), { filename: f });
    ok(true, f + " 可解析");
  } catch (e) {
    ok(false, f + " 解析失败: " + e.message);
  }
});

console.log("[2] 公开 API window.STUDY_DATA（all-bank 概览 + 五个科目题库合并）");
const ctx = { window: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(ctx);
["all-bank.js", "math-bank.js", "english-bank.js", "ee-bank.js", "c-bank.js", "net-bank.js"].forEach((f) => {
  vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f, timeout: 60000 });
});
const D = ctx.window.STUDY_DATA;
ok(!!D, "STUDY_DATA 存在");
ok(Array.isArray(D.questions) && D.questions.length >= 2000, "五科合并共 " + (D.questions || []).length + " 题（≥2000）");
{
  const by = {};
  (D.questions || []).forEach((q) => { by[q.subject] = (by[q.subject] || 0) + 1; });
  const subjCount = Object.keys(by).length;
  const allOk = Object.values(by).every((n) => n >= 300);
  ok(subjCount === 5 && allOk, "五科各≥300题 " + JSON.stringify(by));
}
ok(!!D.chapters && D.chapters.length >= 5, "chapters 存在");
ok(!!D.subjects, "subjects 存在");
ok(!!D.EXAM_PLANS, "EXAM_PLANS 存在");

const ids = (D.questions || []).map((q) => q.id);
ok(new Set(ids).size === ids.length, "题目 id 无重复");

console.log("[3] 每日 30 题种子稳定");
function seededPick(idArr, seedStr, n) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let s = h >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const arr = idArr.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (rnd() * (i + 1)) | 0;
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  return arr.slice(0, n);
}
const a = seededPick(ids, "gxzsb-daily-2026-10-12", 30);
const b = seededPick(ids, "gxzsb-daily-2026-10-12", 30);
const c = seededPick(ids, "gxzsb-daily-2026-10-13", 30);
ok(a.length === 30, "每日抽 30 题");
ok(a.join(",") === b.join(","), "同日种子结果稳定");
ok(a.join(",") !== c.join(","), "跨日种子结果不同");

console.log("[4] 顺序练习语义（ordered 不 shuffle）");
function orderedSlice(pool, limit) {
  const p = pool.slice().sort((x, y) => (x._ord || 0) - (y._ord || 0));
  return limit ? p.slice(0, limit) : p;
}
const sample = D.questions.slice(0, 50).map((q, i) => ({ id: q.id, _ord: i }));
const s1 = orderedSlice(sample, 20).map((q) => q.id);
const s2 = orderedSlice(sample, 20).map((q) => q.id);
ok(s1.join(",") === s2.join(","), "ordered 取前 N 稳定");
ok(s1[0] === sample[0].id, "ordered 从题库原顺序开始");

console.log("[5] index.html 引用文件均存在");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const refs = [...html.matchAll(/src="([^"]+\.js[^"]*)"/g)].map((m) => m[1].split("?")[0]);
refs.forEach((r) => {
  if (/^https?:/.test(r)) return;
  ok(fs.existsSync(path.join(root, r)), "引用存在: " + r);
});

/* ========== T1–T8 回归 ========== */
const appSrc = fs.readFileSync(path.join(root, "app.js"), "utf8");

console.log("[6] T1 路由规范化");
ok(/location\.hash\s*=\s*"#\/practice"/.test(appSrc), "恢复会话使用 #/practice");
ok(!/location\.hash\s*=\s*"#practice"/.test(appSrc), "不再写 #practice（缺斜杠）");
const hashAssigns = [...appSrc.matchAll(/location\.hash\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
const badHash = hashAssigns.filter((h) => /^#[^/]/.test(h));
ok(badHash.length === 0, "全库 location.hash 字面量均以 #/ 开头 (" + hashAssigns.join(", ") + ")");

// 抽取纯函数
const mBegin = appSrc.indexOf("/* __QA_PURE_BEGIN__");
const mEnd = appSrc.indexOf("/* __QA_PURE_END__");
ok(mBegin >= 0 && mEnd > mBegin, "找到 QA 纯函数标记");
const pureSrc = appSrc.slice(mBegin, mEnd);
const pureCtx = { console };
vm.createContext(pureCtx);
vm.runInContext(pureSrc + "\n;this.__QA = { localDayKey, normalizeHashPath, normalizeFilters, normAns, extractSmartPoints, smartGrade, buildDailyIds, buildExamPlan, examPlanQuestionCount, examPlanAnswerCount };", pureCtx, { timeout: 5000 });
const QA = pureCtx.__QA;
ok(!!QA && typeof QA.normalizeHashPath === "function", "纯函数可抽取");

console.log("[6.5] normAns 数学等价归一（P1 判分修复）");
const nA = QA.normAns;
ok(typeof nA === "function", "normAns 可抽取");
ok(nA("x³+x²+x+C") === nA("x^3+x^2+x+c"), "上标/幂等价 x³ ↔ x^3");
ok(nA("１２３") === nA("123"), "全角数字→半角");
ok(nA("X") === nA("x"), "大小写不敏感");
ok(nA("−3") === nA("-3"), "Unicode 减号→ASCII");
ok(nA("2×3") === nA("2*3"), "乘号 ×→*（非字母 x）");
ok(nA("√(1-x²)") === nA("sqrt(1-x2)"), "根号 √→sqrt 并统一上标");
ok(nA("2π/15") === nA("2pi/15"), "π→pi");
ok(nA("x + y") === nA("x+y"), "去除空白");
ok(nA("frac{x³}{3}") === nA("x3/3"), "frac 展开 + 上标压平");
ok(nA("(1,2)") === "(1,2)" && nA("(1,2)") !== nA("12"), "保留括号逗号，防 (1,2)→12 碰撞");
ok(nA("") === "" && nA(null) === "", "空值安全");
ok(nA("−sin x + C") === nA("-sinx+c"), "数学表达式空格/减号/大小写综合等价");

console.log("[6.6] 填空 accept 白名单不得收录错误嵌套/错位变体（#37 mf16/mr15/mf10）");
function matchAnsPure(q, user) {
  const u = nA(user);
  if (!u) return false;
  return [].concat(q.answer || [], q.accept || []).some((a) => nA(a) === u);
}
const acceptCases = [
  { id: "mf16", ok: ["x⁴/4+C", "x^4/4+C", "frac{x^4}{4}+C"], bad: ["x⁴+C", "3x²+C", "x⁴/4", "x^(frac{4}{4})+C", "x(frac{4}{4})+C"] },
  { id: "mr15", ok: ["x²/2+C", "x^2/2+C", "frac{x^2}{2}+C", "0.5x^2+C"], bad: ["x²+C", "2x+C", "x^(frac{2}{2})+C", "x²/2"] },
  { id: "mf10", ok: ["frac{2x}{1+x²}", "frac{2x}{x²+1}", "2x/(1+x²)", "2x/(x²+1)"], bad: ["2x+x²", "(frac{2x}{1})+x^2", "1/(1+x²)"] }
];
for (const c of acceptCases) {
  const q = D.questions.find((x) => x.id === c.id);
  ok(!!q, c.id + " 题库存在");
  if (!q) continue;
  const acceptJson = JSON.stringify(q.accept || []);
  ok(!/\^\(frac|\(frac\{[0-9]+\}\/\{[0-9]+\}\)/.test(acceptJson), c.id + " accept 无错误上标嵌 frac（如 x^(frac{4}{4})）");
  for (const u of c.ok) ok(matchAnsPure(q, u), c.id + " 正确写法判对: " + u);
  for (const u of c.bad) ok(!matchAnsPure(q, u), c.id + " 错误写法判错: " + u);
}

console.log("[6.7] 每日30题选题策略（#40 科目配额 + 题型轮转 + 种子稳定）");
ok(typeof QA.buildDailyIds === "function", "buildDailyIds 可抽取");
{
  const qs = D.questions;
  const dayA = QA.buildDailyIds(qs, "2026-12-02", 30);
  const dayA2 = QA.buildDailyIds(qs, "2026-12-02", 30);
  const dayB = QA.buildDailyIds(qs, "2026-12-03", 30);
  const idSet = new Set(qs.map((q) => q.id));
  ok(dayA.length === 30, "每日抽 30 题（got " + dayA.length + "）");
  ok(new Set(dayA).size === 30, "30 个 id 无重复");
  ok(dayA.every((id) => idSet.has(id)), "全部 id 存在于题库");
  ok(dayA.join(",") === dayA2.join(","), "同日同库结果稳定");
  ok(dayA.join(",") !== dayB.join(","), "跨日结果不同");
  const picked = dayA.map((id) => qs.find((q) => q.id === id));
  const subjCount = {};
  const typeCount = {};
  picked.forEach((q) => { subjCount[q.subject] = (subjCount[q.subject] || 0) + 1; typeCount[q.typeLabel] = (typeCount[q.typeLabel] || 0) + 1; });
  const fiveSubj = ["高等数学", "英语", "电工电子技术基础", "C语言程序设计", "计算机网络基础"];
  ok(fiveSubj.every((s) => (subjCount[s] || 0) >= 3), "五科均有覆盖（" + JSON.stringify(subjCount) + "）");
  const maxSubj = Math.max.apply(null, Object.values(subjCount));
  ok(maxSubj <= 10, "单科不垄断（最多 " + maxSubj + "/30，" + JSON.stringify(subjCount) + "）");
  ok(Object.keys(typeCount).length >= 4, "题型多样 ≥4 种（" + JSON.stringify(typeCount) + "）");
  ok((typeCount["单选"] || 0) <= 22, "单选不超过 22/30（" + (typeCount["单选"] || 0) + "）");
  // 健壮性：无效 id 过滤、空输入、n 截断
  const withBad = QA.buildDailyIds(qs.concat([{ id: "GHOST1" }, { id: "GHOST2" }]), "2026-12-02", 30);
  ok(withBad.length === 30 && withBad.every((id) => idSet.has(id)), "含假 id 时只返回有效题");
  ok(QA.buildDailyIds([], "2026-12-02", 30).length === 0, "空题库返回 []");
  ok(QA.buildDailyIds(qs, "2026-12-02", 5).length === 5, "n=5 截断");
}

console.log("[6.8] 模考试卷标准化与统一标准时长（#43/#44/#47 buildExamPlan，V5.2.4 取消时长档位）");
{
  // 独立加载权威 exam-plans-v2.js：smoke [2] 会二次加载 all-bank.js，其内联旧版 EXAM_PLANS（专项50题）
  // 经 Object.assign 覆盖主 ctx 的 D.EXAM_PLANS；浏览器 boot 仅加载一次且 exam-plans-v2 在后直接赋值，线上以 v2 为准。
  const epCtx = { console: console, window: {} };
  vm.createContext(epCtx);
  vm.runInContext(fs.readFileSync(path.join(root, "exam-plans-v2.js"), "utf8"), epCtx, { filename: "exam-plans-v2.js" });
  const P = epCtx.window.STUDY_DATA.EXAM_PLANS;
  ok(typeof QA.buildExamPlan === "function", "buildExamPlan 可抽取");
  const math = QA.buildExamPlan(P, "math-full");
  ok(math && math.minutes === 120 && math.totalScore === 150, "高数卷标准 120 分钟/150 分");
  ok(QA.examPlanQuestionCount(math) === 23, "高数卷 23 题（10+4+7+2）");
  const ee = QA.buildExamPlan(P, "ee-special");
  ok(QA.examPlanQuestionCount(ee) === 27, "电工专项 27 题（修正旧文案 50 道，got " + QA.examPlanQuestionCount(ee) + "）");
  const pub = QA.buildExamPlan(P, "public-combined");
  ok(pub && pub.minutes === 240 && pub.totalScore === 300 && pub.bySubject, "文化合卷校准 240 分钟/300 分/bySubject");
  ok(pub.sections.length === 2, "文化合卷含数学+英语两段");
  const full = QA.buildExamPlan(P, "full-combined");
  ok(full && full.minutes === 540 && full.totalScore === 600, "全真卷校准 540 分钟/600 分");
  ok(full.sections.length === 5, "全真卷含数学+英语+电工+C+计网五段");
  const eeSec = full.sections.find((s) => s.key === "ee");
  const judge = eeSec.mix.find((m) => m.type === "judge");
  const calc = eeSec.mix.find((m) => m.type === "calc");
  ok(judge.each === 3 && calc.each === 12.5, "全真卷专业段严格对齐考纲：判断3分/应用12.5分");
  const majorCounts = ["ee", "c", "net"].map((k) => {
    const sec = full.sections.find((s) => s.key === k);
    return { n: sec.mix.reduce((a, m) => a + (m.n || 0), 0), score: sec.mix.reduce((a, m) => a + (m.n || 0) * (m.each || 0), 0) };
  });
  ok(majorCounts.every((x) => x.n === 27 && Math.abs(x.score - 100) < 0.01), "全真卷专业三科均匀：各27题/100分");
  ok(QA.examPlanQuestionCount(full) === 144, "全真卷大题/题组口径144（数学23+英语40题组+专业81）");
  // 考纲作答小题口径：英语阅读 5 篇×5 子题=25，英语全卷 60；文化合卷 23+60=83；全真 23+60+81=164
  const en = QA.buildExamPlan(P, "english-full");
  const mj = QA.buildExamPlan(P, "major-combined");
  ok(QA.examPlanAnswerCount(en) === 60, "英语卷作答口径60题（词汇20+阅读25+填空5+翻译9+写作1），got " + QA.examPlanAnswerCount(en));
  ok(QA.examPlanAnswerCount(mj) === 81, "专业合卷作答口径81题（三科各27均分），got " + QA.examPlanAnswerCount(mj));
  ok(QA.examPlanAnswerCount(pub) === 83, "文化合卷作答口径83题（数学23+英语60），got " + QA.examPlanAnswerCount(pub));
  ok(QA.examPlanAnswerCount(full) === 164, "全真卷作答口径164题（数学23+英语60+专业81），got " + QA.examPlanAnswerCount(full));
  ok(QA.examPlanAnswerCount(math) === 23 && QA.examPlanAnswerCount(ee) === 27, "数学23/电工专项27 作答口径一致");
  ok(QA.buildExamPlan(P, "not-exist") === null, "未知卷 id 返回 null");
  const mathCopy = QA.buildExamPlan(P, "math-full");
  mathCopy.minutes = 999;
  ok(QA.buildExamPlan(P, "math-full").minutes === 120, "buildExamPlan 返回深拷贝，不污染静态配置");
  // V5.2.4 起取消紧凑/不限时档位，所有卷统一按 plan.minutes 标准时长开考（时长由配置驱动，非硬编码）
  ok(en.minutes === 120 && mj.minutes === 150, "英语卷标准120分钟/专业合卷标准150分钟");
  ok([math, ee, pub, full, en, mj].every((p) => p && p.minutes > 0), "全部模考卷均为正的标准限时（无 minutes=0 不限时档）");
}

ok(QA.normalizeHashPath("#practice") === "practice", "#practice → practice");
ok(QA.normalizeHashPath("#/practice") === "practice", "#/practice → practice");
ok(QA.normalizeHashPath("#//practice") === "practice", "#//practice → practice");
ok(QA.normalizeHashPath("") === "home", "空 hash → home");
ok(QA.normalizeHashPath("#/subject/math") === "subject/math", "#/subject/math → subject/math");
ok(appSrc.includes("normalizeHashPath") && /parseHash\s*\(\)\s*\{[\s\S]*?normalizeHashPath/.test(appSrc), "parseHash 使用 normalizeHashPath");

console.log("[7] T2 存储兼容 filters / JSON 损坏");
const emptyF = QA.normalizeFilters(null);
ok(Array.isArray(emptyF.diff) && Array.isArray(emptyF.kind), "normalizeFilters(null) 全数组");
const partial = QA.normalizeFilters({ diff: ["基础"] });
ok(Array.isArray(partial.kind) && partial.kind.length === 0, "缺 kind 补 []");
ok(Array.isArray(partial.type) && Array.isArray(partial.status), "缺 type/status 补 []");
const bad = QA.normalizeFilters({ diff: "oops", kind: 1 });
ok(Array.isArray(bad.diff) && bad.diff.length === 0, "非数组字段回落 []");
ok(appSrc.includes("normalizeFilters(load("), "filters 读入走 normalizeFilters");
ok(/const load = \(k, fb\)[\s\S]{0,220}catch/.test(appSrc), "load 捕获 JSON 异常返回默认值");

console.log("[8] T3 模拟考倒计时 / 交卷 / end 持久化");
ok(/formatMMSS/.test(appSrc) && /examTimer/.test(appSrc), "存在 mm:ss 倒计时 UI");
ok(/submitExam/.test(appSrc) && /data-act="submit-exam"/.test(appSrc), "存在交卷按钮与 submitExam");
ok(/未答题将按错误计分/.test(appSrc), "交卷确认文案：未答按错");
ok(/lastSeenAt/.test(appSrc) && /Math\.max\(Date\.now\(\),\s*Number\(s\.lastSeenAt\)/.test(appSrc), "系统时间回拨用 lastSeenAt 保护");
ok(/end:\s*opts\.minutes/.test(appSrc), "startSession 按 minutes 写 end");
ok(/end:\s*restoredEnd/.test(appSrc) && /restoredEnd\s*=\s*d\.end\s*\|\|\s*null/.test(appSrc), "restoreSession 恢复 end（含暂停剩余时间重算）");
ok(/examTimerId/.test(appSrc) && /setInterval\(tickExamTimer/.test(appSrc), "倒计时 interval 存在");

console.log("[9] T4 smartGrade 主观题智能评分");
ok(typeof QA.smartGrade === "function", "smartGrade 存在");
const qTranslate = {
  type: "translate",
  answer: "我们有必要掌握一门外语。",
  accept: ["我们掌握一门外语是必要的"],
  sample: "参考译文：我们有必要掌握一门外语。",
  scorePoints: ["It is necessary for sb to do 结构译对", "master 译为掌握", "语序通顺"],
};
const gEmpty = QA.smartGrade(qTranslate, "");
ok(gEmpty === 0, "空作答 0 分");
const gFull = QA.smartGrade(qTranslate, "我们有必要掌握一门外语。It is necessary for sb to do, master 掌握，语序通顺");
ok(gFull > 0.5, "覆盖要点得分>0.5 (got " + gFull + ")");
const gWeak = QA.smartGrade(qTranslate, "hello");
ok(gWeak < 0.3, "无关作答低分 (got " + gWeak + ")");
const g01 = QA.smartGrade(qTranslate, "我们有必要掌握一门外语。");
ok(g01 >= 0 && g01 <= 1, "得分落在 0–1");
ok(!/record\(q,\s*true\)/.test(appSrc.match(/translate[\s\S]{0,200}record[\s\S]{0,40}/) ? appSrc.match(/translate[\s\S]{0,200}record[\s\S]{0,40}/)[0] : ""), "translate/write 不再恒 record(true)");
ok(/smartGrade\(q/.test(appSrc), "submitQ 调用 smartGrade");
ok(/self-ok/.test(appSrc) && /self-bad/.test(appSrc), "自评按钮 我答对了/需加强");
ok(/智能评分/.test(appSrc) && /参考答案/.test(appSrc), "UI 显示智能评分与参考答案");

console.log("[10] T5 作答防抖 / 键盘 saveSession / 单反馈 / 未答入分母");
ok(/lockAction/.test(appSrc), "选项/提交防抖 lockAction");
ok(/act === "pick"[\s\S]{0,1500}lockAction/.test(appSrc), "pick 单选/判断走防抖（阅读多子题分支提前 return，不占防抖锁）");
// 阅读多子题需连续点击且不整体 render：reading 分支必须在单选防抖锁之前 return，避免 180ms 锁吞掉后续子题选择
const pickStart = appSrc.indexOf('act === "pick"');
const readBranchAt = appSrc.indexOf('if (q.type === "reading")', pickStart);
const readReturnAt = appSrc.indexOf("不render()", readBranchAt);
const pickLockAt = appSrc.indexOf("lockAction(180)", pickStart);
ok(pickStart >= 0 && readBranchAt > pickStart && readReturnAt > readBranchAt && pickLockAt > readReturnAt, "阅读多子题先于防抖 return，连点不丢子题");
const keydownBlock = appSrc.slice(appSrc.indexOf('document.addEventListener("keydown"'));
ok(/s\.sel = opt;\s*saveSession\(\);/.test(keydownBlock), "键盘选选项后 saveSession");
ok(/ArrowRight[\s\S]{0,40}saveSession/.test(keydownBlock), "键盘切题后 saveSession");
// 反馈条：类型分支内不再内嵌 feedback，统一由 done 块输出一次
const typeBranch = appSrc.slice(appSrc.indexOf('q.type === "translate"'), appSrc.indexOf("const ok = !!s.results[q.id]"));
ok(!/class="feedback/.test(typeBranch), "题型分支不再内嵌 feedback（单条反馈）");
ok(/正确 \/ 总题/.test(appSrc) && /含未答/.test(appSrc), "报告未答计入总分与错题");

console.log("[11] T6 本地日界 localDayKey");
ok(typeof QA.localDayKey === "function", "localDayKey 存在");
const dk = QA.localDayKey(new Date(2026, 0, 5, 0, 30, 0));
ok(dk === "2026-01-05", "本地 0 点仍属当日 (got " + dk + ")");
const dk2 = QA.localDayKey(new Date(2026, 11, 31, 23, 59, 0));
ok(dk2 === "2026-12-31", "本地月末 (got " + dk2 + ")");
ok(!/toISOString\(\)\.slice\(0,\s*10\)/.test(appSrc.match(/function touchStreak[\s\S]{0,400}/)[0]), "touchStreak 不用 UTC toISOString 分日");
ok(!/toDateString\(\)/.test(appSrc.match(/function todayDoneCount[\s\S]{0,600}/)[0]), "todayDoneCount 不用 toDateString 混日界");
ok(/function dayKey\(d\)\s*\{\s*return localDayKey\(d\);/.test(appSrc), "dayKey 别名到 localDayKey");

console.log("[12] T7 账号：注册反馈 / 无密码 / 忘记密码 / 闲置 / 锁定");
ok(/withTimeout/.test(appSrc), "存在 withTimeout");
ok(/注册超时（15s）/.test(appSrc), "注册 15s 超时提示");
ok(/注册成功/.test(appSrc), "注册成功提示");
ok(/注册失败/.test(appSrc), "注册失败提示");
ok(/scrubPasswords/.test(appSrc), "存在密码清扫 scrubPasswords");
ok(!/resetPasswordForEmail/.test(appSrc), "忘记密码功能已彻底移除（无 resetPasswordForEmail）");
ok(!/忘记密码/.test(appSrc), "登录页无忘记密码入口");
ok(/IDLE_LOGOUT_MS/.test(appSrc) && /2 \* 60 \* 60 \* 1000/.test(appSrc), "闲置 2h 自动登出");
ok(/loginLocked/.test(appSrc) && /noteLoginFail/.test(appSrc), "登录失败锁定计数");
ok(/Date\.now\(\) \+ 60000/.test(appSrc), "锁定 60s");
ok(/l\.fails >= 5/.test(appSrc), "失败 5 次触发锁定");
// 静态确认：localStorage 写入不含 password 字段字面量
const savePwd = appSrc.match(/localStorage\.setItem\([^)]*password[^)]*\)/gi);
ok(!savePwd || savePwd.length === 0, "无 localStorage.setItem 存 password");

console.log("[13] T8 云同步失败入队 + 轻提示");
ok(/enqueueSync/.test(appSrc), "存在 enqueueSync");
const pushBlock = appSrc.slice(appSrc.indexOf("async function pushProgress"), appSrc.indexOf("function scheduleSync"));
ok(/if \(error\)/.test(pushBlock) && /enqueueSync/.test(pushBlock), "error 分支也入队");
ok(/catch \(e\)/.test(pushBlock) && /enqueueSync/.test(pushBlock), "网络 catch 也入队");
ok(/toastLite/.test(pushBlock), "push 失败有轻提示 toast");

/* ========== T9–T12 回归 ========== */
const pureSrcFull = appSrc.slice(mBegin, mEnd);
vm.runInContext(
  pureSrcFull + "\n;this.__QA2 = { isImportKey, filterImportKeys, collectExportData, guessWrongReason, fileExtOf, smartGrade };",
  pureCtx,
  { timeout: 5000 }
);
const QA2 = pureCtx.__QA2;

console.log("[14] T9 导出/导入白名单");
ok(typeof QA2.isImportKey === "function" && typeof QA2.filterImportKeys === "function", "导入白名单纯函数存在");
ok(QA2.isImportKey("gxzsb.w3") === true, "gxzsb.w3 允许");
ok(QA2.isImportKey("gxzsb.wb.prog") === true, "gxzsb.wb.prog 允许");
ok(QA2.isImportKey("gxzsb.filters") === true, "filters 允许");
ok(QA2.isImportKey("evil.key") === false, "非 gxzsb.* 拒绝");
ok(QA2.isImportKey("password") === false, "password 拒绝");
const imported = QA2.filterImportKeys({
  "gxzsb.a3": [1],
  "gxzsb.session": { i: 1 },
  "gxzsb.wb.goal": 20,
  "gxzsb.daily30": { a: 1 },
  "gxzsb.resetAt": 123,
  notAllowed: "x",
  password: "p",
});
ok(Object.keys(imported).length === 5, "仅保留 5 个白名单 key (got " + Object.keys(imported).length + ")");
ok(!("notAllowed" in imported) && !("password" in imported), "非法 key 被忽略");
const fakeStorage = {
  length: 4,
  _k: ["gxzsb.wb.prog", "gxzsb.filters", "gxzsb.session", "evil"],
  key(i) { return this._k[i]; },
  getItem(k) {
    if (k === "gxzsb.wb.prog") return JSON.stringify({ v0001: 1 });
    if (k === "gxzsb.filters") return JSON.stringify({ diff: [] });
    if (k === "gxzsb.session") return JSON.stringify({ i: 2 });
    return null;
  },
};
const exported = QA2.collectExportData(fakeStorage);
ok(!!exported["gxzsb.wb.prog"] && !!exported["gxzsb.filters"], "导出含 wb 与 filters");
ok("gxzsb.session" in exported && "gxzsb.daily30" in exported && "gxzsb.dailySession" in exported, "导出含 session/daily30/dailySession 槽位");
ok("gxzsb.resetAt" in exported, "导出含 resetAt 槽位");
ok(!("evil" in exported), "导出不含非法 key");
ok(/collectExportData/.test(appSrc) && /filterImportKeys/.test(appSrc), "export/import 使用纯函数");
ok(/坏 JSON|不是合法 JSON|JSON 对象/.test(appSrc), "坏 JSON 有提示");
ok(/isImportKey/.test(appSrc) && /collectExportData/.test(appSrc), "导出扫描 gxzsb.*（含 wb）");
ok(QA2.collectExportData(fakeStorage)["gxzsb.wb.prog"] && QA2.isImportKey("gxzsb.wb.goal"), "gxzsb.wb.* 可导出/可导入");

console.log("[15] T10 错因 / 公式 / 下载工具");
ok(typeof QA2.guessWrongReason === "function", "guessWrongReason 存在");
ok(QA2.guessWrongReason({ type: "calc", stem: "计算下列积分" }) === "formula" || QA2.guessWrongReason({ type: "calc", stem: "计算下列积分" }) === "calc", "计算题给出错因启发");
ok(QA2.guessWrongReason({ stem: "阅读材料".padEnd(70, "。"), type: "single" }) === "read", "长题干 → read");
ok(QA2.guessWrongReason({ stem: "概念题", type: "judge" }) === "concept", "默认 concept");
ok(/reason/.test(appSrc) && /setWrongReason|set-reason/.test(appSrc), "错题记录写 reason，可改");
ok(/by-reason/.test(appSrc), "按错因补练入口存在");
ok(/按错因补练/.test(appSrc), "按错因补练文案存在");
ok(/startsWith\("\\\\frac\{"|startsWith\("frac\{"/.test(appSrc) || (appSrc.includes('\\\\frac{') && appSrc.includes('frac{')), "公式兼容 frac{ 与 \\\\frac{");
ok(/renderMath\(/.test(appSrc), "存在 renderMath");
const searchBlock = appSrc.slice(appSrc.indexOf("function viewSearch"), appSrc.indexOf("function formulaFilter"));
ok(/renderMath\(/.test(searchBlock), "搜索列表用 renderMath");
// 公式上标 ^ / 下标 _（^{...} 组内可含分式）
ok(/"math-sup"/.test(appSrc) && /"math-sub"/.test(appSrc), "公式引擎支持上标 ^ 与下标 _");
ok(/\^\{[\s\S]{0,40}?mathHtml\(inner\)|mathHtml\(inner\)/.test(appSrc), "上/下标组内递归解析（可含分式）");
const mathCssSrc = fs.readFileSync(path.join(root, "styles.css"), "utf8");
ok(/sup\.math-sup, sub\.math-sub/.test(mathCssSrc), "上/下标样式存在");
const mathFbSrc = fs.readFileSync(path.join(root, "formula-book.js"), "utf8");
ok(!/frac\{\^/.test(mathFbSrc), "公式数据无坏写法 frac{^{...}");
ok(!/\^[\s\S]{0,6}?\}\)\{/.test(mathFbSrc), "公式数据无 )}{ 残字符");
ok(typeof QA2.fileExtOf === "function" && QA2.fileExtOf("a.bin") === "bin" && QA2.fileExtOf("x.PDF") === "pdf", "fileExtOf 解析扩展名");

console.log("[16] T11 UI P2 弹窗 / 窄屏 / 滚动 / 主题备份");
ok(/qa-modal-mask/.test(appSrc) && /openModal/.test(appSrc), "自定义弹窗存在");
ok(/e\.target === mask/.test(appSrc), "点遮罩关闭弹窗");
ok(/MutationObserver/.test(appSrc) && /data-theme/.test(appSrc.slice(appSrc.indexOf("function openModal"))), "弹窗主题跟随 data-theme");
ok(/q-nav-row/.test(appSrc), "窄屏 q-actions 导航行结构");
const cssSrc = fs.readFileSync(path.join(root, "styles.css"), "utf8");
ok(/q-nav-row/.test(cssSrc), "CSS 含 q-nav-row");
ok(/flex-direction: column/.test(cssSrc) && /\.q-actions/.test(cssSrc), "q-actions 纵向：提交独占行");
ok(/max-height: 42vh/.test(cssSrc) && /overflow-y: auto/.test(cssSrc), "长题干可滚动");
ok(/\.explain-body \{ max-height/.test(cssSrc), "解析可滚动");
ok(/themeBak|gxzsb\.themeBak/.test(appSrc), "主题备份 key");
ok(/loadThemeSafe/.test(appSrc) && /saveThemeSafe/.test(appSrc), "主题读写加固");

console.log("[17] T12 死代码 / 免责 / 交互增强");
ok(!/var showNav =/.test(appSrc), "showNav 死变量已清");
ok(!/function parse\(str\)/.test(appSrc), "renderMath 死分支 parse 已清");
ok(!/fracToHtml/.test(appSrc), "renderMath 死分支 fracToHtml 已清");
const wbSrc = fs.readFileSync(path.join(root, "wordbook.js"), "utf8");
const genCount = (wbSrc.match(/function genMeaningQuiz/g) || []).length;
ok(genCount === 1, "wordbook genMeaningQuiz 仅一处定义 (got " + genCount + ")");
ok(/游客|未登录/.test(appSrc) && /已登录/.test(appSrc), "免责声明区分游客/已登录");
ok(/一键复制解析|copy-exp/.test(appSrc), "解析一键复制");
ok(/clear-wrong/.test(appSrc) && /清空错题/.test(appSrc), "错题清空入口");
ok(/confirmModal\(/.test(appSrc), "清空/退出用确认弹窗");
ok(/show-shortcuts|答题快捷键/.test(appSrc), "答题快捷键说明");
ok(/exit-exam/.test(appSrc) && /放弃本场/.test(appSrc), "模拟考退出二次确认");
const typeless = (appSrc.match(/<button(?![^>]*type=)[^>]*>/g) || []).length;
ok(typeless === 0, "无 typeless button (got " + typeless + ")");

/* ========== T3/T4 学习一刻 2027 ========== */
console.log("[18] T3 学习一刻数据按 2027 大纲重建");
const learnCtx = { window: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(learnCtx);
vm.runInContext(fs.readFileSync(path.join(root, "all-learn.js"), "utf8"), learnCtx, { timeout: 10000 });
vm.runInContext(fs.readFileSync(path.join(root, "learn-book-2027.js"), "utf8"), learnCtx, { timeout: 10000 });
const LB = learnCtx.window.STUDY_DATA.LEARN_BOOK;
ok(!!LB, "LEARN_BOOK 存在");
const needSubjs = ["高等数学", "英语", "电工电子技术基础", "C语言程序设计", "计算机网络基础"];
needSubjs.forEach((s) => ok(!!LB[s] && LB[s].length >= 3, s + " 有章节 (" + ((LB[s] || []).length) + ")"));
const reqFields = ["id", "name", "outline", "plain", "steps", "example", "answer", "warn", "examTip", "relatedFormula", "level", "minutes"];
let fieldMiss = 0, shortSteps = 0, idSet = new Set(), idDup = 0, totalPts = 0;
needSubjs.forEach((s) => {
  const chs = LB[s] || [];
  let n = 0;
  chs.forEach((ch) => {
    ok(!!ch.chapter, s + " 章节名: " + (ch.chapter || "(空)"));
    (ch.points || []).forEach((p) => {
      n++;
      totalPts++;
      reqFields.forEach((k) => {
        if (p[k] == null || p[k] === "") fieldMiss++;
      });
      if (!Array.isArray(p.steps) || p.steps.length < 3) shortSteps++;
      if (idSet.has(p.id)) idDup++;
      idSet.add(p.id);
    });
  });
  ok(n >= 20, s + " 知识点 ≥20 (got " + n + ")");
});
ok(fieldMiss === 0, "知识点必填字段齐全 (miss " + fieldMiss + ")");
ok(shortSteps === 0, "steps 均 ≥3 (short " + shortSteps + ")");
ok(idDup === 0, "知识点 id 无重复");
ok(totalPts >= 100, "总知识点 ≥100 (got " + totalPts + ")");

console.log("[19] T4 学习一刻列表+详情 UI");
ok(/function viewLearn\(/.test(appSrc), "viewLearn 存在");
ok(/function viewLearnDetail\(/.test(appSrc), "viewLearnDetail 存在");
ok(/p\.plain/.test(appSrc) && /p\.steps/.test(appSrc) && /p\.examTip/.test(appSrc), "详情渲染 plain/steps/examTip");
ok(/p\.outline/.test(appSrc), "列表/详情渲染 outline 考纲标签");
ok(/ch\.chapter/.test(appSrc), "列表按大纲章节分组");
ok(/isEnLang \? escKeep/.test(appSrc), "英语不用 frac（escKeep）");
ok(/mathHtml\(/.test(appSrc), "数理用 mathHtml/frac");
ok(/learn-book-2027\.js/.test(fs.readFileSync(path.join(root, "boot.js"), "utf8")), "boot.js 动态加载 learn-book-2027.js");

console.log("[20] QA 移动端回归：主按钮 / 未答计数 / 非法科目 / 窄屏");
ok(/\.btn-accent\s*\{[^}]*background/.test(cssSrc), "CSS 定义 .btn-accent 背景（今日30题/交卷按钮可见）");
ok(/s\.unansweredAtSubmit\s*=\s*unfilled/.test(appSrc), "交卷时记录未答数");
ok(/s\.unansweredAtSubmit\s*===?\s*"number"\s*\?\s*s\.unansweredAtSubmit/.test(appSrc), "报告页读取交卷未答数");
ok(/if\s*\(!SUBJ\[name\]\)/.test(appSrc) && /未找到/.test(appSrc), "非法科目路由友好兜底");
ok(/@media\s*\(max-width:\s*360px\)/.test(cssSrc) && /\.ring\s*\{[^}]*width:\s*80px/.test(cssSrc), "320px 窄屏 hero 缩小避免折行");
ok(/safe-area-inset-top/.test(cssSrc), "移动端顶部刘海安全区");
ok(/font-size:\s*16px/.test(cssSrc) && /避免 iOS Safari 聚焦时自动放大/.test(cssSrc), "移动端输入框 16px 防 iOS 聚焦放大");

console.log("[21] 移除真题库：入口/路由/页面/事件已清除，题库保留");
ok(!/viewSchool(?![s])|data-act="school"|school-practice|start-exam-paper|route === "school"|真题库/.test(appSrc), "app.js 已无真题库功能（院校查询 viewSchools 保留）");
ok(/\.quick-3\s*\{[^}]*repeat\(3,\s*1fr\)/.test(cssSrc), "首页快捷入口三列网格");
ok(/class="quick-3"/.test(appSrc) && /data-nav="words"/.test(appSrc) && /data-nav="mock"/.test(appSrc), "首页快捷入口含背单词/模拟考");
// 题库本身不受影响：题目总数与五科分布正常
(function () {
  const qs = D.questions || [];
  ok(qs.length >= 2000, "题库共 " + qs.length + " 题（≥2000）");
  ["高等数学","英语","电工电子技术基础","C语言程序设计","计算机网络基础"].forEach(function (name) {
    const c = qs.filter(function (q) { return q.subject === name; }).length;
    ok(c >= 300, name + " " + c + " 题（≥300）");
  });
})();

// [6.9] V5.2.4 英语阅读/阅读填空文章标题补丁：25 篇 reading + 21 篇 fill 必须全部挂载 title
(function () {
  const enCtx = { console: console, window: {} };
  vm.createContext(enCtx);
  vm.runInContext(fs.readFileSync(path.join(root, "english-bank.js"), "utf8"), enCtx, { filename: "english-bank.js" });
  const eqs = (enCtx.window.STUDY_DATA && enCtx.window.STUDY_DATA.questions) || [];
  const rd = eqs.filter((q) => q.type === "reading");
  const fl = eqs.filter((q) => q.type === "fill");
  ok(rd.length === 25 && rd.every((q) => typeof q.title === "string" && q.title.trim()), "英语阅读 25 篇全部带标题（got " + rd.filter((q) => q.title).length + "/25）");
  ok(fl.length === 21 && fl.every((q) => typeof q.title === "string" && q.title.trim()), "阅读填空 21 篇全部带标题（got " + fl.filter((q) => q.title).length + "/21）");
  const appSrc2 = fs.readFileSync(path.join(root, "app.js"), "utf8");
  ok(/q-passage-title/.test(appSrc2) && /q\.title/.test(appSrc2), "做题页文章区外层渲染 q.title（q-passage-title）");
})();

// [6.10] V5.2.5 P0：模考会话必须与题库页遗留题型筛选隔离（startSession 对 opts.exam 豁免 state.filters.type）
(function () {
  const appSrc3 = fs.readFileSync(path.join(root, "app.js"), "utf8");
  // 定位 startSession 内的题型筛选过滤块，确认考试会话被豁免
  const m = appSrc3.match(/if\s*\(!opts\.exam\s*&&\s*state\.filters[\s\S]{0,200}?state\.filters\.type\.includes/);
  ok(!!m, "startSession 题型筛选对考试会话(opts.exam)豁免，避免模考被题库筛选裁剪");
  // 反向守护：非考试练习会话仍应用筛选（豁免不能扩大到所有会话）
  ok(/!opts\.exam\s*&&\s*state\.filters/.test(appSrc3), "豁免条件仅作用于 opts.exam，练习/每日/错题会话仍受筛选");
})();

// [6.11] V5.2.6：考前页草稿卡必须做完整性校验，残缺草稿（如筛选 bug 残留的英语 5 篇阅读）不得展示继续入口
(function () {
  const appSrc4 = fs.readFileSync(path.join(root, "app.js"), "utf8");
  ok(/function\s+getExamDraft[\s\S]{0,1400}?brokenDraft/.test(appSrc4), "getExamDraft 含草稿完整性校验 brokenDraft");
  ok(/expected\s*\*\s*0\.6/.test(appSrc4), "残缺阈值为预期题组量的 60%（腰斩级残缺才隐藏，正常暂停草稿不受影响）");
  // 两个草稿来源（内存会话 / localStorage）都必须经过校验
  const fnBody = appSrc4.match(/function\s+getExamDraft[\s\S]*?\n  \}/);
  ok(!!fnBody && (fnBody[0].match(/brokenDraft\(/g) || []).length >= 2, "内存与 localStorage 两条草稿分支均经过完整性校验");
})();

// [6.12] V5.2.7 答题卷进度条/题号导航优化：作答完成度进度、考试已答圆点态、当前点自动横滚、桌面去重
(function () {
  const appSrc5 = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const cssSrc5 = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  ok(/q-progress-wrap/.test(appSrc5) && /progPct/.test(appSrc5), "做题页顶部进度条按作答完成度 progPct 渲染");
  ok(/dotAnswered/.test(appSrc5) && /answered/.test(appSrc5), "圆点含考试已作答态 dotAnswered/answered");
  ok(/q-dots-top/.test(appSrc5), "顶部圆点带 q-dots-top 类（桌面与右侧答题卡去重）");
  ok(/function\s+scrollActiveDotIntoView/.test(appSrc5) && /route === "practice"\)\s*scrollActiveDotIntoView/.test(appSrc5), "切题后当前题号圆点自动横滚居中");
  ok(/type !== "translate" && qq\.type !== "write"/.test(appSrc5), "考试进度分母与提交按钮同源（排除 translate/write 范文题）");
  ok(/\.q-dot\.answered/.test(cssSrc5) && /\.q-progress-pct/.test(cssSrc5), "样式含 answered 态与百分比徽章");
  ok(!/\.q-dots-top\s*\{[^}]*display:\s*none/.test(cssSrc5), "顶部题号条双端保留（不得 display:none，以免破坏既有 goto 圆点导航）");
  // V5.2.8 线上目检收尾：考试 row 去重复分母（已答 N/M 后接「第 X 题」而非裸 X/Y）；范文题圆点特殊态
  ok(/· 第 " \+ \(s\.i \+ 1\) \+ " 题"/.test(appSrc5), "考试进行中信息行位置段显示「第 X 题」，避免与已答分母重复");
  ok(/is-fanwen/.test(appSrc5) && /\.q-dot\.is-fanwen/.test(cssSrc5), "范文题(translate/write)圆点 is-fanwen 虚线态（双端+深色）");
  ok(/范文题（交卷后自评，不计入进度）/.test(appSrc5), "答题卡图例说明范文题不计入提交进度");
  ok(/const hasFanwen = examLive && s\.q\.some/.test(appSrc5) && /\$\{hasFanwen \?/.test(appSrc5), "范文图例按本卷是否含 translate/write 条件渲染（无范文卷不显示冗余说明）");
})();

console.log(failed ? "\nSMOKE FAILED: " + failed : "\nSMOKE PASSED");
process.exit(failed ? 1 : 0);
