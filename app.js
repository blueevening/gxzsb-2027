/* gxzsb — 全站布局规范实现 */
(function () {
  "use strict";

  /* 离线预缓存文件列表（首次访问自动后台静默下载） */
  var OFFLINE_FILES = ["math-bank.js","english-bank.js","ee-bank.js","c-bank.js","net-bank.js","wordbook.js","formula-book.js","learn-book-2027.js","english-extra.js","exam-plans-v2.js","kp-detail.js","syllabus.js","all-bank.js","all-learn.js","syllabus-sample.js","sb-config.js"];

  /* ===== v2.6.0 UI 防抖工具：导航/滚动/resize 统一入口 ===== */
  function _debounce(fn, wait) {
    var t = null;
    return function () {
      var ctx = this, args = arguments;
      if (t) clearTimeout(t);
      t = setTimeout(function () { t = null; fn.apply(ctx, args); }, wait);
    };
  }
  /* 导航连点守卫：220ms 内同一路由的重复 go() 调用合并为一次，
     避免移动端快速双击 tabbar 触发两次 render、闪烁或状态错乱。 */
  var _lastGoAt = 0, _lastGoPath = "";
  function _guardedGo(path) {
    var now = Date.now();
    var key = String(path || "home");
    if (key === _lastGoPath && (now - _lastGoAt) < 220) return;
    _lastGoAt = now; _lastGoPath = key;
    location.hash = "#/" + key.replace(/^\/+/, "");
  }

  var sb = null;
  function initSb() {
    if (window.supabase && window.SB_CONFIG) {
      try {
        sb = window.supabase.createClient(window.SB_CONFIG.url, window.SB_CONFIG.key);
      } catch(e) {}
    }
  }
  initSb();
  /* supabase SDK 后台异步加载完成后重建 sb（boot.js 先注入 app.js，后加载 SDK）；
     就绪后补做一次会话恢复，修复 app.js 首次执行时 sb 尚为 null、登录态无法恢复的竞态 */
  window.addEventListener("gxzsb:sb-ready", function () { initSb(); restoreAuth(); });
  window.addEventListener("gxzsb:sb-unavailable", function () {
    /* SDK 加载失败：解除会话恢复等待；未登录用户仍可在登录页点「先逛逛」进入游客模式 */
    state.authLoading = false;
    render();
  });

  /* 题库快照：app.js 先于数据就绪注入（登录页不依赖数据），
     数据后台静默加载完成后由 gxzsb:data-ready 重建 */
  let D = window.STUDY_DATA || {};
  function buildQ(dd) {
    return ((dd && dd.questions) || []).map((q, qi) => {
      if (q.type === "choice") q.type = "single";
      if (q.type === "blank") q.type = "fill";
      return {
      ...q,
      _ord: qi,
      difficultyLabel: q.difficultyLabel || ({ 1: "基础", 2: "强化", 3: "冲刺" })[q.difficulty] || "基础",
      typeLabel:
        q.typeLabel ||
        ({ single: "单选", judge: "判断", fill: "填空", calc: "计算", apply: "应用", translate: "翻译", write: "写作" })[q.type] ||
        "单选",
      };
    });
  }
  let Q = buildQ(D);
  let Q_BY_ID = new Map(Q.map((q) => [q.id, q]));

  const SUBJ = {
    高等数学: { cls: "sc-math", short: "高数", color: "#3B82F6", group: "public", score: 150, order: 1 },
    英语: { cls: "sc-en", short: "英语", color: "#8B5CF6", group: "public", score: 150, order: 2 },
    电工电子技术基础: { cls: "sc-ee", short: "电工", color: "#F97316", group: "major", score: 100, order: 3 },
    C语言程序设计: { cls: "sc-c", short: "C语言", color: "#10B981", group: "major", score: 100, order: 4 },
    计算机网络基础: { cls: "sc-net", short: "计网", color: "#06B6D4", group: "major", score: 100, order: 5 },
  };

  const EXAM_DAY = new Date("2027-04-17T09:00:00+08:00");
  const LS = {
    attempts: "gxzsb.a3",
    wrong: "gxzsb.w3",
    fav: "gxzsb.f3",
    notes: "gxzsb.n3",
    marks: "gxzsb.m3",
    theme: "gxzsb.theme",
    last: "gxzsb.last3",
    streak: "gxzsb.streak3",
    history: "gxzsb.his3",
    reports: "gxzsb.rep3",
    vocabPolicy: "gxzsb.vocabExamPolicy.v1",
  };

  const load = (k, fb) => {
    try {
      const raw = localStorage.getItem(k);
      if (raw == null) return fb;
      const v = JSON.parse(raw);
      if (v === null || v === undefined) return fb;
      return v;
    } catch (e) {
      return fb;
    }
  };

  /* ========== V5.3.7 #28 词汇标签化 + 模考 section 正确率驱动 examExclude（纯外层策略，默认保守可回滚） ==========
     背景：PR#20 曾把 ch-en-vocab 126 道词汇 choice + ch-en-1 2 道 single 共 128 道软降级（examExclude，不物理删）。
     本模块不改动题库数据与判分，只在英语全真卷（english-full）组卷池外层：
       1) vocabTagOf 只读给词汇/语法单选打标签；
       2) computeVocabSectionStats 从 state.history 聚合 vocab section 客观题正确率；
       3) decideVocabExamPolicy 保守决策：冷启动/样本不足/低正确率/灰区一律维持基线（q.examExclude），
          仅当样本充足且正确率≥highThreshold 时 relax（放宽纯词汇标签题回 vocab section 候选）；
       4) 策略用户覆盖存独立 LS gxzsb.vocabExamPolicy.v1，可一键 enabled=false 回滚。
     注意：本块必须位于 state 初始化之前（state.vocabExamPolicy 启动时调用 loadVocabExamPolicy）。 */
  const VOCAB_POLICY_LS = LS.vocabPolicy;
  const VOCAB_POLICY_DEFAULT = {
    enabled: true,          // 总开关；false 时完全维持 PR#20 基线，不做任何动态放宽
    highThreshold: 0.80,   // vocab section 正确率≥此值才允许放宽词汇题回归
    lowThreshold: 0.60,    // ≤此值维持基线（本期不自动新增排除，避免误伤语法题）
    minSample: 10,          // 至少累计多少道 vocab 题次才参与决策（约半套 vocab section）
    relaxPlanIds: ["english-full"] // 仅对这些卷的 vocab section 生效，其他卷零影响
  };
  // 纯词汇标签：严格章节 ch-en-vocab，或知识点命中纯词汇白名单（语法类另标 vocab-grammar，不参与自动放宽）
  const VOCAB_KP_RE = /词汇|动词短语|固定搭配|介词|冠词|代词|词性转换|形容词辨析|副词|名词辨析|词义辨析/;
  const VOCAB_GRAMMAR_KP_RE = /时态|语态|情态动词|非谓语|从句|主谓一致|连词|状语|定语|宾语|感叹句|比较级|最高级|疑问词|被动|虚拟语气|倒装/;
  function vocabTagOf(q) {
    if (!q || q.subject !== "英语") return null;
    if (q.type !== "single" && q.type !== "choice") return null; // 仅单选/选择类（choice 经 buildQ 转 single）
    const ch = String(q.chapter || "");
    const kp = String(q.knowledgePoint || "");
    if (ch === "ch-en-vocab" || VOCAB_KP_RE.test(kp)) return "vocab";
    if (VOCAB_GRAMMAR_KP_RE.test(kp)) return "vocab-grammar";
    return null;
  }
  function loadVocabExamPolicy() {
    const p = load(VOCAB_POLICY_LS, null);
    if (!p || typeof p !== "object") return Object.assign({}, VOCAB_POLICY_DEFAULT);
    const out = Object.assign({}, VOCAB_POLICY_DEFAULT);
    if (typeof p.enabled === "boolean") out.enabled = p.enabled;
    [["highThreshold", 0.5, 1], ["lowThreshold", 0, 1], ["minSample", 1, 200]].forEach(([k, lo, hi]) => {
      const v = Number(p[k]);
      if (isFinite(v) && v >= lo && v <= hi) out[k] = v;
    });
    if (Array.isArray(p.relaxPlanIds) && p.relaxPlanIds.length) {
      out.relaxPlanIds = p.relaxPlanIds.filter((x) => typeof x === "string");
    }
    return out;
  }
  function persistVocabExamPolicy(patch) {
    try {
      const cur = loadVocabExamPolicy();
      const next = Object.assign({}, cur, patch || {});
      save(VOCAB_POLICY_LS, next);
      state.vocabExamPolicy = next;
      return next;
    } catch (e) { return loadVocabExamPolicy(); }
  }
  // 从模考历史聚合指定卷 vocab section 的客观题正确率（题组型按 scores ratio，普通题按 results 布尔）
  function computeVocabSectionStats(history, planId) {
    const list = Array.isArray(history) ? history : (state.history || []);
    let correct = 0, total = 0, exams = 0;
    list.forEach((h) => {
      if (!h || !h.exam || !h.exam.sectionOf) return;
      if (planId && h.exam.planId !== planId) return;
      const sec = h.exam.sectionOf;
      let inExam = false;
      (h.ids || []).forEach((id) => {
        const meta = sec[id];
        if (!meta || meta.sectionKey !== "vocab") return;
        inExam = true;
        total += 1;
        const ratio = (h.scores && h.scores[id] != null) ? Number(h.scores[id]) : (h.results && h.results[id] ? 1 : 0);
        if (isFinite(ratio)) correct += Math.max(0, Math.min(1, ratio));
      });
      if (inExam) exams += 1;
    });
    return {
      planId: planId || "english-full",
      exams: exams,
      total: total,
      correct: Math.round(correct * 100) / 100,
      acc: total ? correct / total : null
    };
  }
  // 保守决策：返回 {action:"baseline"|"relax", reason, stats, policy}
  function decideVocabExamPolicy(stats, policy) {
    const pol = policy || (state.vocabExamPolicy || loadVocabExamPolicy());
    const st = stats || computeVocabSectionStats(state.history, "english-full");
    const base = { action: "baseline", reason: "default-baseline", stats: st, policy: pol };
    if (!pol.enabled) return Object.assign({}, base, { reason: "disabled" });
    if (!st || !st.total) return Object.assign({}, base, { reason: "no-data" });
    if (st.total < pol.minSample) return Object.assign({}, base, { reason: "insufficient-sample" });
    if (st.acc == null) return Object.assign({}, base, { reason: "no-acc" });
    if (st.acc >= pol.highThreshold) return { action: "relax", reason: "high-acc", stats: st, policy: pol };
    if (st.acc <= pol.lowThreshold) return Object.assign({}, base, { reason: "low-acc-keep-baseline" });
    return Object.assign({}, base, { reason: "gray-zone-keep-baseline" });
  }
  // 本次组卷动态放宽的题 id 集合：仅 relax 且卷在白名单内时，放宽带 examExclude 的纯词汇标签题
  function vocabRelaxIdSet(planId, decision) {
    const dec = decision || decideVocabExamPolicy();
    if (dec.action !== "relax") return new Set();
    if (!dec.policy.relaxPlanIds || dec.policy.relaxPlanIds.indexOf(planId) < 0) return new Set();
    const set = new Set();
    Q.forEach((q) => {
      if (q && q.examExclude && vocabTagOf(q) === "vocab") set.add(q.id);
    });
    return set;
  }
  // 考前页只读状态条文案（仅 english-full）
  function vocabPolicyStatusHtml(planId) {
    if (planId !== "english-full") return "";
    const pol = state.vocabExamPolicy || loadVocabExamPolicy();
    const st = computeVocabSectionStats(state.history, planId);
    const dec = decideVocabExamPolicy(st, pol);
    let txt, cls;
    if (!pol.enabled) { txt = "词汇策略已关闭 · 维持软降级基线（128 道）"; cls = "muted"; }
    else if (dec.action === "relax") {
      txt = "词汇 section 近期正确率 " + Math.round(st.acc * 100) + "%（" + st.total + " 题次）· 已按数据放宽纯词汇题回归候选";
      cls = "vp-ok";
    } else if (st.total < pol.minSample) {
      txt = "词汇 section 样本不足（" + st.total + "/" + pol.minSample + " 题次）· 维持软降级基线，考完几场后自动评估";
      cls = "muted";
    } else if (st.acc != null) {
      txt = "词汇 section 近期正确率 " + Math.round(st.acc * 100) + "% · 维持软降级基线（阈值 " + Math.round(pol.highThreshold * 100) + "% 才放宽）";
      cls = "muted";
    } else {
      txt = "词汇策略待数据 · 维持软降级基线";
      cls = "muted";
    }
    return '<div class="vocab-policy-bar ' + cls + '" data-vocab-policy="1">'
      + '<span class="vpb-label">词汇模考策略：</span>' + txt + '</div>';
  }

  // 存储满 / 隐私模式 / 被系统清理时，写入会静默失败；至少让用户知道进度没保住。
  // 同一会话只提示一次，避免每次答题都弹。
  let storageWarned = false;
  function warnStorageOnce(where, e) {
    try { console.warn("[gxzsb] 本地存储写入失败（" + where + "）：", e); } catch (e2) {}
    if (storageWarned) return;
    storageWarned = true;
    try { toastLite("本地存储不可用或空间不足，本次进度可能未保存", 4000); } catch (e3) {}
  }
  const save = (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch (e) {
      warnStorageOnce(k, e);
    }
  };

  /* __QA_PURE_BEGIN__ — 纯函数，供 scripts/smoke.js 抽取单测 */
  function localDayKey(d) {
    const dt = d || new Date();
    return dt.getFullYear() + "-" + String(dt.getMonth() + 1).padStart(2, "0") + "-" + String(dt.getDate()).padStart(2, "0");
  }
  function normalizeHashPath(hash) {
    let raw = String(hash == null ? "" : hash);
    if (raw.charAt(0) === "#") raw = raw.slice(1);
    raw = raw.replace(/^\/+/, "");
    return raw || "home";
  }
  function normalizeFilters(f) {
    const fb = { diff: [], type: [], status: [], kind: [] };
    if (!f || typeof f !== "object" || Array.isArray(f)) return fb;
    return {
      diff: Array.isArray(f.diff) ? f.diff.slice() : [],
      type: Array.isArray(f.type) ? f.type.slice() : [],
      status: Array.isArray(f.status) ? f.status.slice() : [],
      kind: Array.isArray(f.kind) ? f.kind.slice() : [],
    };
  }
  function normAns(s) {
    return String(s ?? "")
      .replace(/\s+/g, "")
      .replace(/[，,；;：:！!？?（）()【】[\]'"‘’“”、·．|]/g, "")
      .toLowerCase()
      // 全角字符 → 半角
      .replace(/[\uFF01-\uFF5E]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xfee0); })
      // frac{a}{b} → a/b（处理嵌套，循环 2 次）
      .replace(/frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2")
      .replace(/frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2")
      // 删除 ^ 与花括号残留（x^2 → x2；e^{x} → ex）
      .replace(/[\^{}]/g, "")
      // Unicode 数学符号 → 键盘可输入的 ASCII 等价
      .replace(/[\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079]/g, function (ch) {
        return { "\u2070": "0", "\u00b9": "1", "\u00b2": "2", "\u00b3": "3", "\u2074": "4", "\u2075": "5", "\u2076": "6", "\u2077": "7", "\u2078": "8", "\u2079": "9" }[ch];
      })
      .replace(/[\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089]/g, function (ch) {
        return { "\u2080": "0", "\u2081": "1", "\u2082": "2", "\u2083": "3", "\u2084": "4", "\u2085": "5", "\u2086": "6", "\u2087": "7", "\u2088": "8", "\u2089": "9" }[ch];
      })
      .replace(/[\u02e3\u02b2\u02b0\u02b7]/g, function (ch) {
        return { "\u02e3": "x", "\u02b2": "r", "\u02b0": "h", "\u02b7": "w" }[ch];
      })
      .replace(/\u2212/g, "-")
      .replace(/\u00d7/g, "x")
      .replace(/\u00f7/g, "/")
      .replace(/\u2264/g, "<=")
      .replace(/\u2265/g, ">=")
      .replace(/\u2260/g, "!=")
      .replace(/\u221a/g, "v")
      .replace(/\u03c0/g, "pi")
      .replace(/\u221e/g, "inf")
      .replace(/\u222a/g, "u")
      .replace(/\u2229/g, "n")
      .replace(/\u2208/g, "in")
      .replace(/[\u2192\u2190\u21d2]/g, "->")
      .replace(/[\u222b\u2211\u2215]/g, "");
  }
  function extractSmartPoints(q) {
    const pts = [];
    const push = (s) => {
      String(s || "")
        .split(/[，,；;、\n\r|/]+/)
        .map((x) => String(x).replace(/^\s*[•\-–—*\d.、（）()【】\[\]]+\s*/, "").trim())
        .filter((x) => x && x.length >= 1 && x.length <= 48)
        .forEach((x) => pts.push(x));
    };
    if (q && q.answer) push(Array.isArray(q.answer) ? q.answer.join("，") : q.answer);
    (q && q.accept ? q.accept : []).forEach(push);
    (q && q.scorePoints ? q.scorePoints : []).forEach(push);
    const skipHead = /^(秒懂考点|保姆口诀|第[一二三四五六七八九十]+步|结论|考点|一步步怎么算|认清敌人|回忆武器|举一反三|选项逐个分析|避坑|答案|题目|范文|译文|评分要点)/;
    const fromBrackets = (txt) => {
      const br = String(txt || "").match(/【([^】]+)】/g) || [];
      br.forEach((b) => {
        const t = b.replace(/^【|】$/g, "").trim();
        if (!t || skipHead.test(t)) return;
        if (t.length >= 2 && t.length <= 40) pts.push(t);
      });
    };
    fromBrackets(q && q.sample);
    fromBrackets(q && q.hint);
    fromBrackets(q && q.analysis);
    fromBrackets(q && q.explain);
    return Array.from(new Set(pts)).slice(0, 16);
  }
  function smartGrade(q, userText) {
    const u = normAns(userText);
    if (!u) return 0;
    const points = extractSmartPoints(q);
    if (!points.length) return 0;
    const userRaw = String(userText || "").toLowerCase();
    let hit = 0;
    points.forEach((p) => {
      const pn = normAns(p);
      if (!pn) return;
      if (u.indexOf(pn) >= 0 || userRaw.indexOf(String(p).toLowerCase()) >= 0) hit++;
      else if (pn.length >= 4 && u.indexOf(pn.slice(0, Math.ceil(pn.length * 0.7))) >= 0) hit++;
    });
    return Math.max(0, Math.min(1, hit / points.length));
  }
  /* T9–T12 纯函数 */
  function isImportKey(k) {
    return typeof k === "string" && /^gxzsb\./.test(k);
  }
  function filterImportKeys(obj) {
    const out = {};
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
    Object.keys(obj).forEach(function (k) {
      if (isImportKey(k) && obj[k] != null) out[k] = obj[k];
    });
    return out;
  }
  function collectExportData(storage) {
    const out = {};
    if (!storage) return out;
    try {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k || !isImportKey(k)) continue;
        try {
          const v = JSON.parse(storage.getItem(k));
          out[k] = v === undefined ? null : v;
        } catch (e) {
          out[k] = null;
        }
      }
    } catch (e) {}
    ["gxzsb.filters", "gxzsb.session", "gxzsb.dailySession", "gxzsb.daily30", "gxzsb.resetAt"].forEach(function (k) {
      if (!(k in out)) out[k] = null;
    });
    return out;
  }
  function guessWrongReason(q) {
    if (!q || typeof q !== "object") return "concept";
    const type = String(q.type || "");
    const stem = String(q.stem || "");
    const ans = Array.isArray(q.answer) ? q.answer.join(" ") : String(q.answer || "");
    const all = stem + " " + ans + " " + String(q.analysis || "") + " " + String(q.hint || "");
    if (/frac\{|\\frac\{|\blim\b|∫|∑|√|求导|积分|导数|公式/.test(all) || type === "calc") return "formula";
    if (type === "fill" || type === "apply" || /计算|求解|解方程|证明|化简/.test(stem)) return "calc";
    if (stem.length >= 60 || /阅读|材料|不正确|不符合|except|NOT/i.test(stem)) return "read";
    return "concept";
  }
  function fileExtOf(name) {
    const s = String(name == null ? "" : name);
    const i = s.lastIndexOf(".");
    return i >= 0 && i < s.length - 1 ? s.slice(i + 1).toLowerCase() : "";
  }
  /* 答案归一化（实际生效版，P1 判分修复）：
     在保守 trim 基线上叠加安全的数学等价转换，使学生常见 ASCII/Unicode 写法与题库
     answer/accept 等价匹配。用户输入与标准答案双侧统一过本函数，不改变“正确答案判对”。
     设计约束：① 去空白 + 小写（数学表达式空格/大小写无语义，#29 accept 亦去空格）；
     ② 全角 ASCII→半角；③ frac 展开并清理 LaTeX 幂/分组符号 ^ { } \；
     ④ 上标/下标与 − × ÷ ≤ ≥ ≠ √ π ∞ 等→ASCII 等价（乘号修正为 *，勿用字母 x）；
     ⑤ 保留 ( ) [ ] , . ; 等结构标点，避免 (1,2)→12 这类危险碰撞（全角标点已转半角）。
     注意：上方 133 行历史强版因同名函数声明被本版覆盖，仅留作参考，勿直接恢复
     （其 ×→x、激进删除括号/逗号存在误判风险）。 */
  function normAns(s) {
    if (s == null) return "";
    let t = String(s);
    t = t.replace(/　/g, " ").replace(/\s+/g, "");            // 全角空格转半角后去除全部空白
    t = t.toLowerCase();                                        // 大小写不敏感
    t = t.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)); // 全角 ASCII→半角
    t = t.replace(/frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2"); // frac{a}{b}→a/b（嵌套两轮）
    t = t.replace(/frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2");
    t = t.replace(/[\\^{}]/g, "");                              // 清理 LaTeX 反斜杠/幂符/分组花括号
    t = t.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (ch) => ({ "⁰":"0","¹":"1","²":"2","³":"3","⁴":"4","⁵":"5","⁶":"6","⁷":"7","⁸":"8","⁹":"9" }[ch]));
    t = t.replace(/[₀₁₂₃₄₅₆₇₈₉]/g, (ch) => ({ "₀":"0","₁":"1","₂":"2","₃":"3","₄":"4","₅":"5","₆":"6","₇":"7","₈":"8","₉":"9" }[ch]));
    t = t.replace(/−/g, "-").replace(/×/g, "*").replace(/÷/g, "/");
    t = t.replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/≠/g, "!=");
    t = t.replace(/√/g, "sqrt").replace(/π/g, "pi").replace(/∞/g, "inf");
    t = t.replace(/[→←⇒]/g, "->");
    return t;
  }
  function ansEqual(a, b) { return normAns(a) === normAns(b); }

  // #40 每日30题选题：日期种子稳定洗牌（与 seededPick 同 FNV+mulberry32 算法，纯函数可单测）
  function stableShuffle(arr, seedStr) {
    let h = 2166136261;
    for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
    let s = h >>> 0;
    const rnd = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const out = (arr || []).slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = (rnd() * (i + 1)) | 0;
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }
  // #40 每日30题选题策略：科目权重配额（公共两科为主、专业三科均衡）+ 科内题型轮转（避免单选垄断）。
  // 纯函数：同日同库结果稳定、跨日不同；不依赖 state/localStorage，供 smoke [6.7] 与 getDaily30 复用。
  function buildDailyIds(questions, dateKey, n) {
    n = n || 30;
    const pool = (questions || []).filter((q) => q && q.id);
    if (!pool.length) return [];
    const bySubj = new Map();
    pool.forEach((q) => {
      if (!bySubj.has(q.subject)) bySubj.set(q.subject, []);
      bySubj.get(q.subject).push(q);
    });
    // 公共课（高数/英语）各 26%，专业三科各 16%（公共 52% / 专业 48%，对齐专升本公共+专业合卷结构）
    const weights = { "高等数学": 0.26, "英语": 0.26, "电工电子技术基础": 0.16, "C语言程序设计": 0.16, "计算机网络基础": 0.16 };
    const subs = Object.keys(weights).filter((s) => bySubj.has(s));
    // 未来新增科目（不在权重表）按题量占比补入，避免漏选
    bySubj.forEach((qs, s) => { if (subs.indexOf(s) === -1) subs.push(s); });
    const raw = subs.map((s) => ({ s, w: weights[s] != null ? weights[s] : (bySubj.get(s).length / pool.length), avail: bySubj.get(s).length, q: 0 }));
    // 最大余数法分配名额
    let assigned = 0;
    raw.forEach((r) => { r.q = Math.floor(r.w * n); assigned += r.q; });
    let rem = n - assigned;
    const byFrac = raw.slice().sort((a, b) => (b.w * n - Math.floor(b.w * n)) - (a.w * n - Math.floor(a.w * n)));
    let k = 0;
    while (rem > 0 && byFrac.length) { byFrac[k % byFrac.length].q++; rem--; k++; }
    // 配额超过该科可用题量时 clamp，缺口按权重分给有富余的科目
    let guard = 0;
    let changed = true;
    while (changed && guard++ < 20) {
      changed = false;
      raw.forEach((r) => {
        if (r.q > r.avail) {
          const over = r.q - r.avail;
          r.q = r.avail;
          changed = true;
          let need = over;
          raw.filter((o) => o !== r && o.q < o.avail)
            .sort((a, b) => b.w - a.w)
            .forEach((o) => {
              if (need <= 0) return;
              const add = Math.min(need, o.avail - o.q);
              o.q += add; need -= add;
            });
        }
      });
    }
    const typeOrder = ["单选", "判断", "填空", "计算", "解答", "应用", "阅读", "阅读填空", "翻译", "写作", "策略"];
    const out = [];
    raw.forEach((r) => {
      const qs = bySubj.get(r.s);
      const groups = new Map();
      qs.forEach((q) => {
        const t = q.typeLabel || "单选";
        if (!groups.has(t)) groups.set(t, []);
        groups.get(t).push(q);
      });
      // 题型组先按固定考纲顺序排列，再用日期种子稳定洗牌组顺序：同日稳定、跨日轮转起点变化，避免每天都是同一批头部题
      const baseTypes = Array.from(groups.keys()).sort((a, b) => {
        const ia = typeOrder.indexOf(a), ib = typeOrder.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || String(a).localeCompare(String(b));
      });
      const orderedTypes = stableShuffle(baseTypes, "gxzsb-daily-" + dateKey + "-" + r.s + "-types");
      const shuffled = {};
      orderedTypes.forEach((t) => {
        shuffled[t] = stableShuffle(groups.get(t).map((q) => q.id), "gxzsb-daily-" + dateKey + "-" + r.s + "-" + t);
      });
      const ptr = {};
      orderedTypes.forEach((t) => { ptr[t] = 0; });
      let taken = 0;
      while (taken < r.q) {
        let progressed = false;
        for (const t of orderedTypes) {
          if (taken >= r.q) break;
          if (ptr[t] < shuffled[t].length) { out.push(shuffled[t][ptr[t]++]); taken++; progressed = true; }
        }
        if (!progressed) break;
      }
    });
    // 兜底：若配额分配后仍不足 n（极端题量），用全库稳定洗牌补足
    if (out.length < n) {
      const have = new Set(out);
      const rest = stableShuffle(pool.map((q) => q.id).filter((id) => !have.has(id)), "gxzsb-daily-" + dateKey + "-rest");
      for (const id of rest) { if (out.length >= n) break; out.push(id); }
    }
    return out.slice(0, n);
  }

  // #43/#44/#47 模考试卷标准化：静态 6 套直接深拷贝；动态文化合卷/全真合卷在此集中合并与校准时长。
  // 纯函数（plans 由参数传入），供 viewMock / viewExamStart / exam act / smoke [6.8] 复用，避免三处重复合并逻辑。
  function buildExamPlan(plans, planId) {
    plans = plans || {};
    if (plans[planId]) {
      try { return JSON.parse(JSON.stringify(plans[planId])); } catch (e) { return plans[planId]; }
    }
    const M = plans["math-full"], E = plans["english-full"], MJ = plans["major-combined"];
    if (planId === "public-combined" && M && E) {
      return {
        id: "public-combined", title: "文化合卷", module: "public", subject: null,
        minutes: 240, totalScore: 300, bySubject: true,
        note: "高等数学 + 英语 · 两科连考（标准 240 分钟）",
        sections: [
          { key: "math", label: "高等数学", subject: "高等数学", mix: M.sections.map((s) => ({ type: s.type, n: s.n, each: s.each })) },
          { key: "english", label: "英语", subject: "英语", mix: E.sections.map((s) => ({ type: s.type, n: s.n, each: s.each, subN: s.subN, subEach: s.subEach })) }
        ]
      };
    }
    if (planId === "full-combined" && M && E && MJ) {
      // 全真卷 = 公共两科（数学+英语）+ 专业基础综合（电工/C/计网），题量与分值严格对齐 2027 考纲：
      // 数学 23 题/150、英语 60 题/150（阅读 5 篇×5 子题=25）、专业综合 81 题/300（官方合卷总量；三科各27为题库均分方案），合计 164 题/600 分。
      // 专业段直接复用 major-combined 考纲 mix（判断 3 分、应用 12.5 分），不再二次改分；三科同配即均匀。
      const cloneMix = (mix) => mix.map((m) => ({ ...m }));
      return {
        id: "full-combined", title: "全真模拟卷", module: "combined", subject: null,
        minutes: 540, totalScore: 600, bySubject: true,
        note: "数学23 + 英语60 + 专业81 = 164题/600分；考纲连考参考390分钟，本练习卷标准540分钟",
        sections: [
          { key: "math", label: "高等数学", subject: "高等数学", mix: M.sections.map((s) => ({ type: s.type, n: s.n, each: s.each })) },
          { key: "english", label: "英语", subject: "英语", mix: E.sections.map((s) => ({ type: s.type, n: s.n, each: s.each, subN: s.subN, subEach: s.subEach })) },
          ...MJ.sections.map((sec) => ({ key: sec.key, label: sec.label, subject: sec.subject, mix: cloneMix(sec.mix) }))
        ]
      };
    }
    return null;
  }
  // 试卷大题/题组数量：bySubject 遍历各 section.mix.n；普通卷累加 sections.n（阅读一篇按 1 道大题计，子题不重复计）
  function examPlanQuestionCount(plan) {
    if (!plan || !Array.isArray(plan.sections)) return 0;
    let n = 0;
    plan.sections.forEach((sec) => {
      if (Array.isArray(sec.mix)) sec.mix.forEach((m) => { n += (m.n || 0); });
      else n += (sec.n || 0);
    });
    return n;
  }
  // 考生实际作答小题数（考纲口径，用于模考列表/考前页展示）：
  // 阅读题组（type=reading 且带 subN）一篇含 subN 个小题，按 n*subN 计；其余题型一题计一。
  // 注意：仅用于外层展示，组卷/会话/判分仍按题组对象（examPlanQuestionCount），不拆 reading 子题。
  function examPlanAnswerCount(plan) {
    if (!plan || !Array.isArray(plan.sections)) return 0;
    const unit = (type, n, subN) => {
      const per = (type === "reading" && subN) ? subN : 1;
      return (n || 0) * per;
    };
    let n = 0;
    plan.sections.forEach((sec) => {
      if (Array.isArray(sec.mix)) {
        sec.mix.forEach((m) => { n += unit(m.type, m.n, m.subN); });
      } else {
        n += unit(sec.type, sec.n, sec.subN);
      }
    });
    return n;
  }
  /* __QA_PURE_END__ */

  /* 主题持久化：主 key 异常时读备份 key */
  function loadThemeSafe() {
    try {
      const t = load(LS.theme, null);
      if (t === "dark" || t === "light") return t;
    } catch (e) {}
    try {
      const b = load("gxzsb.themeBak", null);
      if (b === "dark" || b === "light") return b;
    } catch (e) {}
    return "light";
  }
  function saveThemeSafe(t) {
    const v = t === "dark" ? "dark" : "light";
    try {
      save(LS.theme, v);
      save("gxzsb.themeBak", v);
    } catch (e) {
      try { save("gxzsb.themeBak", v); } catch (e2) {}
    }
    return v;
  }
  function applyFontSize() {
    var k = state.fontSize || "md";
    var scale = k === "sm" ? 0.92 : (k === "lg" ? 1.1 : 1.0);
    // 页面大量使用硬编码 px，改根字号(rem)无效；用 zoom 整体缩放，所有 px 跟着变
    document.documentElement.style.zoom = scale;
  }

  const state = {
    route: "home",
    params: {},
    authLoading: true,
    attempts: load(LS.attempts, []),
    wrong: load(LS.wrong, {}),
    fav: load(LS.fav, {}),
    notes: load(LS.notes, {}),
    marks: load(LS.marks, {}),
    theme: loadThemeSafe(),
    last: load(LS.last, null),
    streak: load(LS.streak, { d: null, n: 0, today: 0 }),
    history: load(LS.history, []),
    reports: load(LS.reports, []),
    session: null, wrongTab: "wrong",
    practiceMode: load("gxzsb.practiceMode", "test"),
    forgetCurve: load("gxzsb.forgetCurve", "mid"),
    fontSize: load("gxzsb.fontSize", "md"),
    autoNext: load("gxzsb.autoNext", false),
    filters: normalizeFilters(load('gxzsb.filters', null)),
    formulaTab: "高等数学",
    searchQ: "",
    formulaBatch: {},   // 公式专练分批记忆：key=subj::name -> 下一批 index；启动时从独立 LS gxzsb.formulaBatch.v1 恢复（V5.3.4，仅公式外层 UI 状态）
    vocabExamPolicy: loadVocabExamPolicy(), // V5.3.7 #28 词汇 section 正确率驱动 examExclude 的用户覆盖/最近决策（纯外层策略，默认保守基线）
  };

  /* ========== 云端进度同步 ========== */
  const SYNC_FIELDS = {
    attempts: "gxzsb.a3",
    wrong: "gxzsb.w3",
    fav: "gxzsb.f3",
    notes: "gxzsb.n3",
    marks: "gxzsb.m3",
    last: "gxzsb.last3",
    streak: "gxzsb.streak3",
    history: "gxzsb.his3",
    reports: "gxzsb.rep3",
  };
  let syncTimer = null;
  let syncing = false;           // 正在应用远端数据时，避免回环上传
  let progressChannel = null;

  function activeUser() {
    return (state.user && !state.user.isGuest && sb) ? state.user : null;
  }

  /* 游客免登标记：用户在登录页主动点「先逛逛」后写入，持久化后刷新/直达内页都不再弹登录 */
  function isGuestFlag() {
    try { return localStorage.getItem("gxzsb.guest") === "1"; } catch (e) { return false; }
  }

  /* 本地是否存在 supabase 会话令牌（同步预判）：已登录用户刷新时先显示恢复加载态，避免闪到登录页 */
  function hasStoredAuthToken() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf("sb-") === 0 && k.indexOf("-auth-token") > 0) {
          var v = localStorage.getItem(k);
          if (v && v !== "null") return true;
        }
      }
    } catch (e) {}
    return false;
  }

  function gatherLocal() {
    const out = { _v: 1 };
    Object.keys(SYNC_FIELDS).forEach((f) => { out[f] = state[f]; });
    out.nick = load("gxzsb.nick", null);
    out.resetAt = load("gxzsb.resetAt", 0) || 0;
    return out;
  }

  function emptyStudyPayload(resetAt, nick) {
    return {
      _v: 1,
      attempts: [],
      wrong: {},
      fav: {},
      marks: {},
      notes: {},
      streak: { d: null, n: 0, today: 0 },
      last: null,
      history: [],
      reports: [],
      nick: nick || null,
      resetAt: resetAt || Date.now(),
    };
  }

  function applyData(data) {
    if (!data || typeof data !== "object") return;
    Object.keys(SYNC_FIELDS).forEach((f) => {
      if (data[f] !== undefined) {
        state[f] = data[f];
        save(SYNC_FIELDS[f], data[f]);
      }
    });
    if (data.nick) save("gxzsb.nick", data.nick);
    if (data.resetAt != null) save("gxzsb.resetAt", data.resetAt || 0);
  }

  function mergeMap(a, b, pick) {
    const out = Object.assign({}, a || {});
    Object.keys(b || {}).forEach((k) => {
      if (out[k] === undefined) out[k] = b[k];
      else out[k] = pick(out[k], b[k]);
    });
    return out;
  }

  // 该侧最新一条学习数据的时间（答题 / 错题 / 最近一次学习）。
  // 用于判断 resetAt 是否仍然代表「当前已清空」：若重置后又产生了更晚的学习记录，
  // 说明那次 resetAt 已被新数据覆盖（旧版本注册时误写的 resetAt 也属此情况），不应再据此清空。
  function latestStudyAt(s) {
    if (!s || typeof s !== "object") return 0;
    let t = 0;
    (s.attempts || []).forEach((r) => { if (r && (r.at || 0) > t) t = r.at || 0; });
    if (s.last && (s.last.at || 0) > t) t = s.last.at || 0;
    Object.keys(s.wrong || {}).forEach((id) => {
      const w = s.wrong[id];
      if (w && (w.last || 0) > t) t = w.last || 0;
    });
    return t;
  }

  function mergeProgress(local, remote) {
    if (!remote || typeof remote !== "object") return local;
    const lR = Number(local && local.resetAt) || 0;
    const rR = Number(remote && remote.resetAt) || 0;
    // resetAt 仅在「该侧重置之后没有再产生任何更晚的学习数据」时才有效。
    const rEff = rR > 0 && latestStudyAt(remote) <= rR;
    const lEff = lR > 0 && latestStudyAt(local) <= lR;
    // 任一侧发生了真正的「重置/清除」：用较新且仍有效的 resetAt 整包覆盖，禁止把旧学习数据合并回来
    if (rEff && rR > lR) {
      return emptyStudyPayload(rR, remote.nick || (local && local.nick) || null);
    }
    if (lEff && lR > rR) {
      return emptyStudyPayload(lR, (local && local.nick) || remote.nick || null);
    }
    const out = Object.assign({}, local);

    // attempts：保留每次作答，按 (questionId, at) 去重，按时间排序，截断 1500
    const am = new Map();
    (local.attempts || []).concat(remote.attempts || []).forEach((r) => {
      if (!r || r.questionId == null) return;
      const key = r.questionId + "#" + r.at;
      const ex = am.get(key);
      if (!ex || (r.at || 0) > (ex.at || 0)) am.set(key, r);
    });
    out.attempts = Array.from(am.values()).sort((x, y) => (x.at || 0) - (y.at || 0)).slice(-1500);

    // wrong：同题取错误次数 n、时间 last、复习到期 due 都较大者
    out.wrong = mergeMap(local.wrong, remote.wrong, (x, y) => ({
      n: Math.max(x.n || 0, y.n || 0),
      last: Math.max(x.last || 0, y.last || 0),
      due: Math.max(x.due || 0, y.due || 0),
    }));

    // fav：任一收藏即为 true
    out.fav = mergeMap(local.fav, remote.fav, (x, y) => !!(x || y));
    // marks：并集
    out.marks = mergeMap(local.marks, remote.marks, (x, y) => (x || y));
    // notes：取非空且较长者
    out.notes = mergeMap(local.notes, remote.notes, (x, y) => {
      const xs = String(x || ""), ys = String(y || "");
      if (!xs) return ys;
      if (!ys) return xs;
      return ys.length > xs.length ? ys : xs;
    });

    // streak：连续天数取大；日期以较新为准
    const ls = local.streak || {}, rs = remote.streak || {};
    out.streak = {
      d: (rs.d && (!ls.d || rs.d >= ls.d)) ? rs.d : ls.d,
      n: Math.max(ls.n || 0, rs.n || 0),
      today: Math.max(ls.today || 0, rs.today || 0),
    };

    // last：取时间较新的
    const ll = local.last, rl = remote.last;
    out.last = (rl && (!ll || (rl.at || 0) > (ll.at || 0))) ? rl : ll;

    // history / reports：按标识去重合并
    const uniqBy = (arr, keyfn) => {
      const m = new Map();
      (arr || []).forEach((x) => { const k = keyfn(x); if (x != null && !m.has(k)) m.set(k, x); });
      return Array.from(m.values());
    };
    out.history = uniqBy((local.history || []).concat(remote.history || []),
      (x) => (x && (x.id || x.date || JSON.stringify(x))));
    out.reports = uniqBy((local.reports || []).concat(remote.reports || []),
      (x) => (x && (x.id || JSON.stringify(x))));

    out.nick = remote.nick || local.nick || null;
    out.theme = local.theme;   // 主题为设备本地偏好，不参与同步
    // 仅保留仍然有效的 resetAt；已被新数据覆盖的污染标记（如旧版本注册时写入）归零，避免继续随同步扩散
    out.resetAt = Math.max(lEff ? lR : 0, rEff ? rR : 0);
    return out;
  }

  function enqueueSync(payload) {
    try {
      save("gxzsb.syncQueue", { at: Date.now(), data: payload || gatherLocal() });
    } catch (e2) {}
  }

  // 云同步状态（仅用于"我的"页展示，不频繁 render）
  var syncUI = { status: "idle", at: 0 };
  function setSyncStatus(st) {
    syncUI.status = st;
    syncUI.at = Date.now();
    if (state.route === "me") render();
  }

  async function pushProgress(data, attempt) {
    const u = activeUser();
    if (!u) return;
    const n = attempt || 0;
    const payload = data || gatherLocal();
    setSyncStatus("syncing");
    try {
      const { error } = await sb.from("progress").upsert(
        { user_id: u.id, data: payload, updated_at: new Date().toISOString() },
        { onConflict: "user_id" }
      );
      if (error) {
        console.warn("sync push:", error.message);
        // 服务端返回 error：一律入队 + 轻提示
        enqueueSync(payload);
        setSyncStatus("error");
        toastLite("进度暂存本地，稍后自动同步");
        if (n < 2) setTimeout(() => pushProgress(data, n + 1), 1500 * (n + 1));
      } else {
        setSyncStatus("ok");
      }
    } catch (e) {
      // 离线/网络失败：入队 + 轻提示
      enqueueSync(payload);
      setSyncStatus("error");
      toastLite("网络异常，进度已暂存");
      if (n < 2) setTimeout(() => pushProgress(data, n + 1), 2000 * (n + 1));
    }
  }

  function scheduleSync() {
    if (!activeUser() || syncing) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => pushProgress(), 600);
  }

  async function pullAndMerge() {
    const u = activeUser();
    if (!u) return;
    // 先冲掉离线队列
    try {
      const q = load("gxzsb.syncQueue", null);
      if (q && q.data) {
        localStorage.removeItem("gxzsb.syncQueue");
        await pushProgress(q.data);
      }
    } catch (e) {}
    try {
      const { data, error } = await sb.from("progress")
        .select("data,updated_at").eq("user_id", u.id).maybeSingle();
      if (error) return;
      const local = gatherLocal();
      let merged = local;
      if (data && data.data) merged = mergeProgress(local, data.data);
      syncing = true;
      applyData(merged);
      syncing = false;
      render();
      await pushProgress(merged);
    } catch (e) { syncing = false; }
  }

  function subscribeRealtime() {
    const u = activeUser();
    if (!u) return;
    try {
      if (progressChannel) { sb.removeChannel(progressChannel); progressChannel = null; }
      progressChannel = sb.channel("progress-" + u.id)
        .on("postgres_changes",
          { event: "UPDATE", schema: "public", table: "progress", filter: "user_id=eq." + u.id },
          (payload) => {
            if (syncing) return;
            const row = payload.new;
            if (!row || !row.data) return;
            const merged = mergeProgress(gatherLocal(), row.data);
            syncing = true;
            applyData(merged);
            syncing = false;
            render();
          })
        .subscribe();
    } catch (e) {}
  }

  function stopRealtime() {
    try { if (progressChannel) { sb.removeChannel(progressChannel); progressChannel = null; } } catch (e) {}
  }

  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const attr = (s) => esc(s).replace(/'/g, "&#39;");
  const shuffle = (a) => {
    const x = a.slice();
    for (let i = x.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      [x[i], x[j]] = [x[j], x[i]];
    }
    return x;
  };
  const qById = (id) => Q_BY_ID.get(id) || Q.find((x) => x.id === id);
  const daysLeft = () => Math.max(0, Math.ceil((EXAM_DAY - Date.now()) / 86400000));

  let actionLockUntil = 0;
  function lockAction(ms) {
    const now = Date.now();
    if (now < actionLockUntil) return false;
    actionLockUntil = now + (ms || 250);
    return true;
  }

  function toastLite(msg, ms, opts) {
    try {
      var el = document.getElementById("qaToast");
      if (!el) {
        el = document.createElement("div");
        el.id = "qaToast";
        el.className = "qa-toast";
        el.setAttribute("role", "status");
        el.setAttribute("aria-live", "polite");
        document.body.appendChild(el);
      }
      // 复制成功反馈走蓝色半透明浮层：显式 opts.tone 优先（兼容第三参直接传字符串）；
      // 未显式指定时按文案集中推断，"复制失败/错误"不命中，避免错误提示也变蓝。
      var tone = (opts && (opts.tone || opts)) || null;
      if (typeof tone !== "string") tone = null;
      var text = String(msg || "");
      if (!tone && /复制/.test(text) && !/失败|错误|异常/.test(text)) tone = "copy";
      el.className = "qa-toast" + (tone ? " is-" + tone : "");
      el.textContent = text;
      el.classList.add("is-on");
      clearTimeout(el._t);
      el._t = setTimeout(function () { el.classList.remove("is-on"); }, ms || 2800);
    } catch (e) {}
  }
  /* toast 别名：兼容带时长参数的调用（部分历史代码调用 toast 而非 toastLite） */
  function toast(msg, ms) { toastLite(msg, ms); }
  function fallbackCopy(txt) {
    try {
      const ta = document.createElement("textarea");
      ta.value = String(txt || "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      toastLite("已复制");
    } catch (e) {
      toastLite("复制失败，请手动选择文本");
    }
  }

  /* ===== 轻量弹窗：点遮罩关闭；主题跟随 data-theme ===== */
  function closeModal() {
    const m = document.getElementById("qaModal");
    let prevFocus = null;
    if (m) {
      prevFocus = m._prevFocus || null;
      if (m._themeObserver) {
        try { m._themeObserver.disconnect(); } catch (e) {}
        m._themeObserver = null;
      }
      if (m.parentNode) m.parentNode.removeChild(m);
    }
    document.documentElement.classList.remove("qa-modal-open");
    // 焦点归还给打开弹窗前触发的元素
    if (prevFocus && document.body.contains(prevFocus)) {
      try { prevFocus.focus({ preventScroll: true }); } catch (e) {}
    }
  }
  function openModal(opts) {
    opts = opts || {};
    closeModal();
    const mask = document.createElement("div");
    mask.id = "qaModal";
    mask.className = "qa-modal-mask";
    mask.setAttribute("data-theme", state.theme);
    mask.addEventListener("click", function (e) {
      if (e.target === mask) closeModal();
    });
    const box = document.createElement("div");
    box.className = "qa-modal-box";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    const title = document.createElement("div");
    title.className = "qa-modal-title";
    title.id = "qaModalTitle";
    title.textContent = String(opts.title || "提示");
    box.setAttribute("aria-labelledby", "qaModalTitle");
    const body = document.createElement("div");
    body.className = "qa-modal-body";
    if (opts.html) body.innerHTML = opts.html;
    else body.textContent = String(opts.body || "");
    const acts = document.createElement("div");
    acts.className = "qa-modal-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-ghost";
    cancel.textContent = opts.cancelText || "取消";
    cancel.addEventListener("click", function () {
      closeModal();
      if (opts.onCancel) opts.onCancel();
    });
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "btn btn-primary";
    ok.textContent = opts.okText || "确定";
    ok.addEventListener("click", function () {
      closeModal();
      if (opts.onOk) opts.onOk();
    });
    if (opts.hideCancel) cancel.style.display = "none";
    acts.appendChild(cancel);
    acts.appendChild(ok);
    box.appendChild(title);
    box.appendChild(body);
    box.appendChild(acts);
    mask.appendChild(box);
    document.body.appendChild(mask);
    document.documentElement.classList.add("qa-modal-open");

    // 记录打开前焦点，关闭时归还；ESC 等同取消；Tab 在弹窗内循环（焦点陷阱）
    mask._prevFocus = document.activeElement;
    mask.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
        if (opts.onCancel) opts.onCancel();
        return;
      }
      if (e.key !== "Tab") return;
      var nodes = box.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])");
      var list = Array.prototype.filter.call(nodes, function (el) { return el.offsetParent !== null; });
      if (!list.length) { e.preventDefault(); return; }
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    ok.focus();
    // 主题切换时弹窗跟随
    const mo = new MutationObserver(function () {
      mask.setAttribute("data-theme", document.documentElement.getAttribute("data-theme") || "light");
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    mask._themeObserver = mo;
    return mask;
  }
  function confirmModal(title, body, onOk, opts) {
    openModal(Object.assign({ title: title, body: body, onOk: onOk }, opts || {}));
  }

  /* ========== 账号安全：超时 / 失败锁定 / 密码不落盘 / 闲置登出 ========== */
  function withTimeout(promise, ms, onTimeout) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () {
        if (done) return;
        done = true;
        if (onTimeout) onTimeout();
        reject(new Error("timeout"));
      }, ms || 15000);
      Promise.resolve(promise).then(function (v) {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(v);
      }, function (e) {
        if (done) return;
        done = true;
        clearTimeout(t);
        reject(e || new Error("auth error"));
      });
    });
  }
  function getLoginLock() {
    return load("gxzsb.loginLock", { fails: 0, until: 0 }) || { fails: 0, until: 0 };
  }
  function loginLocked() {
    var l = getLoginLock();
    if (l.until && Date.now() < l.until) return Math.ceil((l.until - Date.now()) / 1000);
    return 0;
  }
  function noteLoginFail() {
    var l = getLoginLock();
    l.fails = (l.fails || 0) + 1;
    if (l.fails >= 5) {
      l.until = Date.now() + 60000;
      l.fails = 0;
    }
    save("gxzsb.loginLock", l);
    return l;
  }
  function clearLoginFails() {
    save("gxzsb.loginLock", { fails: 0, until: 0 });
  }
  function scrubPasswords() {
    try {
      var kill = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k) continue;
        var lk = String(k).toLowerCase();
        if (
          lk.indexOf("password") >= 0 ||
          lk.indexOf("passwd") >= 0 ||
          lk.indexOf("pwd") >= 0 ||
          lk.indexOf("secret") >= 0
        ) {
          // 不误删主题/学习键：仅当键名像密码
          if (lk.indexOf("gxzsb") === 0 || lk.indexOf("user") >= 0 || lk.indexOf("auth") >= 0 || lk.indexOf("login") >= 0 || lk.indexOf("account") >= 0 || lk.indexOf("password") >= 0 || lk.indexOf("passwd") >= 0 || lk.indexOf("pwd") >= 0) {
            kill.push(k);
          }
        }
      }
      // 明确的历史键
      ["gxzsb.password", "gxzsb.pwd", "gxzsb.passwd", "password", "pwd"].forEach(function (k) {
        if (localStorage.getItem(k) != null) kill.push(k);
      });
      Array.from(new Set(kill)).forEach(function (k) {
        try { localStorage.removeItem(k); } catch (e) {}
      });
    } catch (e) {}
  }

  const IDLE_LOGOUT_MS = 2 * 60 * 60 * 1000; // 2h
  let idleTimer = null;
  function resetIdleTimer() {
    if (idleTimer) clearTimeout(idleTimer);
    if (!state.user || state.user.isGuest) return;
    idleTimer = setTimeout(function () {
      if (!state.user || state.user.isGuest) return;
      try { if (sb) sb.auth.signOut(); } catch (e) {}
      state.user = null;
      try { localStorage.removeItem("gxzsb.guest"); } catch (e) {}
      stopRealtime();
      toastLite("闲置超过 2 小时，已自动退出登录");
      go("login");
      render();
    }, IDLE_LOGOUT_MS);
  }

  function subjOf(name) {
    return SUBJ[name] || { cls: "", short: name, color: "#64748B", group: "major", score: 100, order: 9 };
  }

  function chapterList() {
    const out = [];
    (D.chapters || []).forEach((sub) => {
      (sub.children || []).forEach((c) => {
        const qs = Q.filter((q) => q.chapter === c.id);
        const at = state.attempts.filter((a) => a.chapter === c.id);
        const acc = at.length ? Math.round((at.filter((x) => x.correct).length / at.length) * 100) : null;
        out.push({
          ...c,
          subject: sub.subject,
          module: sub.module,
          count: qs.length,
          done: new Set(at.map((x) => x.questionId).filter(Boolean)).size,
          acc,
        });
      });
    });
    return out;
  }

  function subjStat(name) {
    // 预计算各科题目总数，避免每次 filter 遍历全库
    if (!_subjTotalCache) {
      _subjTotalCache = {};
      Q.forEach((q) => { _subjTotalCache[q.subject] = (_subjTotalCache[q.subject] || 0) + 1; });
    }
    let total = _subjTotalCache[name] || 0;
    // 题库还没加载完时，用预估题数显示
    if (!total && D.meta && D.meta.estimatedPerSubject && D.meta.estimatedPerSubject[name]) {
      total = D.meta.estimatedPerSubject[name];
    }
    const at = state.attempts.filter((a) => a.subject === name);
    const done = new Set(at.map((a) => a.questionId).filter(Boolean)).size;
    const acc = at.length ? Math.round((at.filter((a) => a.correct).length / at.length) * 100) : null;
    return { total, done, acc, pct: total ? Math.round((done / total) * 100) : 0 };
  }
  let _subjTotalCache = null;

  // 全库题数：真实题数为准；题库尚未加载完时回退到数据文件声明的预估值；都没有则返回 null（显示"—"）
  function totalQuestions() {
    const realQ = (D.questions || []).length;
    if (realQ > 0) return realQ;
    if (D.meta && D.meta.estimatedQuestions) return D.meta.estimatedQuestions;
    return null;
  }

  function dueCount() {
    return Object.keys(state.wrong).filter((id) => {
      const w = state.wrong[id];
      return !w.mastered && (w.due || 0) <= Date.now();
    }).length;
  }

  function weakPoints(n = 5) {
    const map = new Map();
    Q.forEach((q) => {
      if (!map.has(q.knowledgePoint))
        map.set(q.knowledgePoint, { point: q.knowledgePoint, subject: q.subject, t: 0, c: 0 });
    });
    state.attempts.forEach((a) => {
      const it = map.get(a.point);
      if (it) {
        it.t++;
        if (a.correct) it.c++;
      }
    });
    return Array.from(map.values())
      .map((r) => ({ ...r, rate: r.t ? Math.round((r.c / r.t) * 100) : null }))
      .sort((a, b) => {
        if (a.rate == null && b.rate == null) return 0;
        if (a.rate == null) return -1;
        if (b.rate == null) return 1;
        return a.rate - b.rate;
      })
      .slice(0, n);
  }

  function touchStreak() {
    const t = localDayKey();
    const s = state.streak;
    if (s.d === t) s.today = (s.today || 0) + 1;
    else {
      const y = localDayKey(new Date(Date.now() - 86400000));
      s.n = s.d === y ? (s.n || 0) + 1 : 1;
      s.d = t;
      s.today = 1;
    }
    save(LS.streak, s);
  }

  /* ========== 每日 30 题（按日锁定题组） ========== */
  function dayKey(d) {
    return localDayKey(d);
  }
  function seededPick(ids, seedStr, n) {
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
    const arr = ids.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = (rnd() * (i + 1)) | 0;
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr.slice(0, n);
  }
  function getDaily30() {
    const key = dayKey();
    let d = load("gxzsb.daily30", null);
    if (d && d.date === key && Array.isArray(d.ids) && d.ids.length) return d.ids;
    // #40 科目配额 + 题型轮转的均衡选题（纯函数 buildDailyIds，同日稳定）；seededPick 保留给按日期补做等场景
    const ids = buildDailyIds(Q, key, 30);
    d = { date: key, ids };
    save("gxzsb.daily30", d);
    return ids;
  }
  // P2-4：按指定日期取那一天的 30 题（用于补做）
  function getDaily30ByDate(dateKey) {
    return seededPick(Q.map((q) => q.id), "gxzsb-daily-" + dateKey, 30);
  }
  // #38 今日30题统一入口：确保五科题库就绪 → 恢复当日草稿 → 取题并校验 id 有效性 → 建会话。
  // 旧实现按需加载后用游离按钮 dispatchEvent 重触发（document 委托收不到），且缓存 id 失效时
  // startSession 空 pool 不拦截，直接落到「没有可练习的题目」。此处统一兜底，不碰判分/会话内部结构。
  async function startDaily() {
    var allSubjects = ["高等数学", "英语", "电工电子技术基础", "C语言程序设计", "计算机网络基础"];
    var notLoadedDaily = allSubjects.filter(function (s) { return !window.isSubjectBankLoaded || !window.isSubjectBankLoaded(s); });
    if (notLoadedDaily.length) {
      toast("正在加载题库…", 2000);
      try {
        await Promise.all(notLoadedDaily.map(function (s) { return window.loadSubjectBank(s); }));
        D = window.STUDY_DATA || {};
        Q = buildQ(D);
        Q_BY_ID = new Map(Q.map(function (q) { return [q.id, q]; }));
        _subjTotalCache = null;
      } catch (e) {
        toast("题库加载失败，请刷新重试");
        return;
      }
    }
    // 只恢复「每日 30 题」本身，绝不能把题库练习误当成每日任务
    if (restoreSession(true)) { go("practice"); render(); return; }

    var day = localDayKey();
    var dailyIds = getDaily30();
    // 缓存/种子里的 id 可能因题库更新或按需加载时序而失效：先过滤出当前题库真实存在的 id
    var validIds = dailyIds.map(qById).filter(Boolean).map(function (q) { return q.id; });
    if (!validIds.length) {
      // 整份缓存失效（如旧版本 id 被替换）：清掉坏缓存，按当前题库重新生成
      try { localStorage.removeItem("gxzsb.daily30"); } catch (e) {}
      dailyIds = getDaily30();
      validIds = dailyIds.map(qById).filter(Boolean).map(function (q) { return q.id; });
    }
    if (!validIds.length) {
      toastLite("题库尚未就绪，请稍后重试");
      return;
    }
    // 部分失效：回写清洗后的有效 id，避免下次再走空过滤
    if (validIds.length !== dailyIds.length) {
      save("gxzsb.daily30", { date: day, ids: validIds });
    }
    // 今天已答过的题保留进度，避免计数卡住 / 重复作答
    var pre = {};
    state.attempts.forEach(function (a) {
      if (!a || !a.questionId) return;
      if (localDayKey(new Date(a.at || 0)) !== day) return;
      if (validIds.indexOf(a.questionId) === -1) return;
      pre[a.questionId] = !!a.correct;
    });
    startSession({ ids: validIds, title: "每日 30 题", ordered: true, daily: true, results: pre });
  }
  function todayDoneCount() {
    const d = load("gxzsb.daily30", null);
    const key = localDayKey();
    if (!d || d.date !== key || !Array.isArray(d.ids)) return 0;
    const set = new Set(d.ids.map(String));
    const done = new Set();
    state.attempts.forEach((a) => {
      if (!a || a.questionId == null) return;
      if (!set.has(String(a.questionId))) return;
      if (localDayKey(new Date(a.at || 0)) !== key) return;
      done.add(String(a.questionId));
    });
    // 当前每日会话里已作答的也计入（防止 attempts 尚未落库时计数不动）
    if (state.session && state.session.daily && state.session.results) {
      Object.keys(state.session.results).forEach((id) => {
        if (set.has(String(id))) done.add(String(id));
      });
    }
    try {
      const raw = localStorage.getItem("gxzsb.dailySession");
      if (raw) {
        const ds = JSON.parse(raw);
        if (ds && ds.date === key && ds.results) {
          Object.keys(ds.results).forEach((id) => {
            if (set.has(String(id))) done.add(String(id));
          });
        }
      }
    } catch (e) {}
    return Math.min(done.size, 30);
  }

  /* ========== 学习数据重置（只清学习记录） ========== */
  const STUDY_KEYS = [LS.attempts, LS.wrong, LS.fav, LS.notes, LS.marks, LS.last, LS.streak, LS.history, LS.reports,
    "gxzsb.wb.prog", "gxzsb.wb.today", "gxzsb.wb.order"];
  function resetLearningData() {
    STUDY_KEYS.forEach((k) => localStorage.removeItem(k));
    localStorage.removeItem("gxzsb.session");
    localStorage.removeItem("gxzsb.dailySession");
    localStorage.removeItem("gxzsb.daily30");
    const resetAt = Date.now();
    save("gxzsb.resetAt", resetAt);
    state.attempts = [];
    state.wrong = {};
    state.fav = {};
    state.notes = {};
    state.marks = {};
    state.last = null;
    state.streak = { d: null, n: 0, today: 0 };
    state.history = [];
    state.reports = [];
    state.session = null;
    return resetAt;
  }
  function backupThenResetLearning() {
    try {
      const bak = { at: Date.now(), data: {} };
      STUDY_KEYS.forEach((k) => { bak.data[k] = load(k, null); });
      bak.data["gxzsb.daily30"] = load("gxzsb.daily30", null);
      save("gxzsb.bak." + Date.now(), bak);
    } catch (e) {}
    // 注册新账号：仅做「本机隔离」清空，避免串上本机旧账号/游客数据。
    // 注意：这里不能写 resetAt。resetAt 只在用户主动「重置学习数据」时用于跨设备清空；
    // 新账号云端本就为空，若写入 resetAt 会污染云端，之后任何新设备登录都会把云端
    // 正常数据误判为「已重置」而整包清空（换设备进度全丢）。
    STUDY_KEYS.forEach((k) => localStorage.removeItem(k));
    localStorage.removeItem("gxzsb.session");
    localStorage.removeItem("gxzsb.dailySession");
    localStorage.removeItem("gxzsb.daily30");
    localStorage.removeItem("gxzsb.resetAt");
    state.attempts = [];
    state.wrong = {};
    state.fav = {};
    state.notes = {};
    state.marks = {};
    state.last = null;
    state.streak = { d: null, n: 0, today: 0 };
    state.history = [];
    state.reports = [];
    state.session = null;
  }

  /* P1-L1 遗忘曲线三档：单位天。wrong[n]=第 n+1 次错后的间隔；right[n]=答对降级后的间隔 */
  const FORGET_CURVES = {
    fast: { label: "快", wrong: [0, 1, 3, 7], right: [1, 3, 7, 15] },
    mid:  { label: "中", wrong: [0, 1, 2, 4, 7, 15], right: [3, 7, 15, 30] },
    slow: { label: "慢", wrong: [0, 2, 5, 10, 20, 30], right: [5, 10, 20, 30] }
  };
  function getCurve() {
    var k = state.forgetCurve || "mid";
    return FORGET_CURVES[k] || FORGET_CURVES.mid;
  }
  function record(q, ok) {
    // 移动端震动反馈：答对短震(10ms)，答错长震(30ms)
    try { if (navigator.vibrate) navigator.vibrate(ok ? 10 : 30); } catch(e) {}
    state.attempts.push({
      questionId: q.id,
      correct: ok,
      at: Date.now(),
      point: q.knowledgePoint,
      subject: q.subject,
      chapter: q.chapter,
    });
    if (state.attempts.length > 1500) state.attempts = state.attempts.slice(-1500);
    save(LS.attempts, state.attempts);
    const prev = state.wrong[q.id] || {};
    const curve = getCurve();
    if (!ok) {
      const n = (prev.n || 0) + 1;
      const gapIdx = Math.min(n - 1, curve.wrong.length - 1);
      const gap = curve.wrong[gapIdx] * 86400000;
      const reason = prev.reason || guessWrongReason(q);
      // P1-2：做错重置连对计数
      state.wrong[q.id] = { ...prev, n, rs: 0, last: Date.now(), due: Date.now() + gap, reason, mastered: false };
    } else if (prev.n) {
      // P1-2：连续做对 3 次才自动移出错题本（符合记忆曲线），否则延长复习间隔
      const rs = (prev.rs || 0) + 1;
      if (rs >= 3 && !prev.mastered) {
        delete state.wrong[q.id];
      } else {
        const n = Math.max(prev.n - 1, 0);
        const gapIdx = Math.min(Math.max(n, 1) - 1, curve.right.length - 1);
        const gap = curve.right[gapIdx] * 86400000;
        state.wrong[q.id] = { ...prev, n, rs, last: Date.now(), due: prev.mastered ? Number.MAX_SAFE_INTEGER : Date.now() + gap, mastered: !!prev.mastered };
      }
    }
    save(LS.wrong, state.wrong);
    // P2-4：补做历史题不计连续打卡
    if (!(state.session && state.session.reviewMode)) touchStreak();
    scheduleSync();
  }
  function setWrongReason(qid, reason) {
    if (!qid || !reason) return;
    const w = state.wrong[qid];
    if (!w) return;
    w.reason = reason;
    save(LS.wrong, state.wrong);
    scheduleSync();
  }

  /* ========== 路由 ========== */
  function parseHash() {
    const raw = normalizeHashPath(location.hash || "#/home");
    const parts = raw.split("/").filter(Boolean).map((p) => p);
    const page = parts[0] || "home";
    return { route: page, params: parts.slice(1) };
  }

  function go(path) {
    _guardedGo(path);
  }

  const NAV = [
    { id: "home", ico: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>', label: "首页" },
    { id: "learn", ico: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>', label: "学习一刻" },
    { id: "bank", ico: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>', label: "题库" },
    { id: "words", ico: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>', label: "单词" },
    { id: "wrong", ico: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>', label: "错题" },
    { id: "formula", ico: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>', label: "公式" },
    { id: "me", ico: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>', label: "我的" },
  ];

  const TAB_NAV_IDS = ["home","bank","words","wrong","me"];
  const TAB_NAV = NAV.filter(function(n){ return TAB_NAV_IDS.indexOf(n.id) >= 0; });
  function renderNav() {
    // 登录页不显示导航；其余页面一律恢复底部 tab / 侧栏
    const isLoginRoute = state.route === "login" || (!state.user && sb && !state.authLoading);
    if (isLoginRoute) {
      hideNav();
      return;
    }
    showNav();
    const html = NAV.map(
      (n) =>
        `<button class="tab-item ${state.route === n.id || (n.id === "bank" && state.route === "subject") || (n.id === "words" && (state.route === "word-learn" || state.route === "word-review" || state.route === "word-list")) ? "is-active" : ""}" data-nav="${n.id}" type="button"><span class="ico">${n.ico}</span><span>${n.label}</span></button>`
    ).join("");
    const tabHtml = TAB_NAV.map(
      (n) =>
        `<button class="tab-item ${state.route === n.id || (n.id === "bank" && state.route === "subject") || (n.id === "words" && (state.route === "word-learn" || state.route === "word-review" || state.route === "word-list")) ? "is-active" : ""}" data-nav="${n.id}" type="button"><span class="ico">${n.ico}</span><span>${n.label}</span></button>`
    ).join("");
    $("#tabbar").innerHTML = tabHtml;
    $("#sideNav").innerHTML = tabHtml;  /* 桌面侧边栏也用和手机底部一致的核心按钮 */
    document.querySelectorAll("[data-nav]").forEach((b) =>
      b.addEventListener("click", () => go(b.getAttribute("data-nav")))
    );
  }

  function setTitle(title, showBack) {
    if ($("#pageTitle")) $("#pageTitle").textContent = title;
    if ($("#btnBack")) $("#btnBack").hidden = !showBack;
    try { document.title = title + " · 广西专升本"; } catch (e) {}
  }

  /* ========== 页面：首页 ========== */
  /* ========== 首页：严格对齐 2027 专升本大纲三卷结构 ========== */
  function viewHome() {
    setTitle("广西专升本练习", false);
    const due = dueCount();
    const last = state.last;
    const plans = D.EXAM_PLANS || {};
    const days = daysLeft();
    const todayDone = todayDoneCount();
    const streakN = (state.streak && state.streak.n) || 0;

    // 本周(近7天)做题统计
    const weekAgo = Date.now() - 7 * 86400000;
    const weekList = (state.attempts || []).filter(function (a) { return a.at >= weekAgo; });
    const weekN = weekList.length;
    const weekAcc = weekN ? Math.round((weekList.filter(function (a) { return a.correct; }).length / weekN) * 100) : null;

    // 全库已练 / 正确率（去重题目）
    const doneIds = new Set(state.attempts.map((a) => a.questionId).filter(Boolean));
    const totalQ = totalQuestions();
    const totalDone = doneIds.size;
    const okN = state.attempts.filter((a) => a.correct).length;
    const acc = state.attempts.length ? Math.round((okN / state.attempts.length) * 100) : null;
    const wrongCount = Object.keys(state.wrong || {}).filter(function(id){ return !state.wrong[id].mastered; }).length;
    const favCount = Object.keys(state.fav || {}).length;

    // 按大纲卷：用分值权重估算「备考完成度」
    function moduleProgress(names) {
      let done = 0, total = 0, right = 0, answered = 0;
      names.forEach(function (n) {
        const p = subjStat(n);
        const w = (SUBJ[n] && SUBJ[n].score) || 100;
        done += p.done * w;
        total += (p.total || 0) * w;
        if (p.acc != null) {
          right += p.acc * (p.done || 0) * w;
          answered += (p.done || 0) * w;
        }
      });
      return {
        pct: total ? Math.min(100, Math.round((done / total) * 100)) : 0,
        acc: answered ? Math.round(right / answered) : null,
        done,
        total
      };
    }

    const mathP = subjStat("高等数学");
    const enP = subjStat("英语");
    const majP = moduleProgress(["电工电子技术基础", "C语言程序设计", "计算机网络基础"]);
    const ready = Math.min(
      100,
      Math.round(
        ((mathP.pct * 150 + enP.pct * 150 + majP.pct * 300) / 600) * 0.7 +
          ((acc || 0) / 100) * 30
      )
    );

    const typePill = (items) =>
      (items || [])
        .map(
          (s) =>
            `<span class="type-pill"><b>${esc(s.label)}</b><i>${esc(s.desc)}</i></span>`
        )
        .join("");
    const SYL_MATH = [
      { label: "\u5355\u9879\u9009\u62e9", desc: "10\u9898 \u00b7 50\u5206" },
      { label: "\u586b\u7a7a", desc: "4\u9898 \u00b7 20\u5206" },
      { label: "\u89e3\u7b54", desc: "7\u9898 \u00b7 56\u5206" },
      { label: "\u5e94\u7528", desc: "2\u9898 \u00b7 24\u5206" }
    ];
    const SYL_EN = [
      { label: "\u8bcd\u6c47\u8bed\u6cd5\u5355\u9009", desc: "20\u9898 \u00b7 40\u5206" },
      { label: "\u9605\u8bfb", desc: "30\u9898 \u00b7 60\u5206" },
      { label: "\u7ffb\u8bd1", desc: "9\u9898 \u00b7 32\u5206" },
      { label: "\u5199\u4f5c", desc: "1\u9898 \u00b7 18\u5206" }
    ];
    const SYL_MAJ = [
      { label: "\u5355\u9879\u9009\u62e9", desc: "30\u9898 \u00b7 120\u5206" },
      { label: "\u5224\u65ad", desc: "15\u9898 \u00b7 45\u5206" },
      { label: "\u586b\u7a7a", desc: "30\u9898 \u00b7 60\u5206" },
      { label: "\u5e94\u7528", desc: "6\u9898 \u00b7 75\u5206" }
    ];
    function outlineCard(opt) {
      return `
        <article class="outline-card">
          <header class="oc-hd">
            <div>
              <div class="oc-title">${esc(opt.title)}</div>
              <div class="oc-sub">${esc(opt.sub)}</div>
            </div>
            <div class="oc-score"><b>${opt.score}</b><span>分</span></div>
          </header>
          <div class="oc-meta">
            <span class="pill">${esc(opt.metaLabel || (opt.minutes + " 分钟"))}</span>
          </div>
          <div class="oc-types">${opt.typesHtml || ""}</div>
        </article>
      `;
    }

    const SYL_PDF = {
      math: { href: "assets/syllabus/高等数学考试大纲（2027年版）.pdf", name: "高等数学考试大纲（2027年版）.pdf" },
      en: { href: "assets/syllabus/英语考试大纲（2027年版）.pdf", name: "英语考试大纲（2027年版）.pdf" },
      maj: { href: "assets/syllabus/电子与信息大类专业基础综合课考试大纲（2027年版）.pdf", name: "电子与信息大类专业基础综合课考试大纲（2027年版）.pdf" }
    };

    const mathPlan = plans["math-full"];
    const enPlan = plans["english-full"];
    const majPlan = plans["major-combined"];

    return `
      <!-- 考情 Hero -->
      <section class="home-hero">
        <div class="hh-left">
          <div class="hh-tag">2027 广西专升本 · 电子与信息大类</div>
          <div class="hh-pdfs">
            <a href="${attr(SYL_PDF.math.href)}" download="${attr(SYL_PDF.math.name)}" target="_blank" rel="noopener">数学大纲</a>
            <a href="${attr(SYL_PDF.en.href)}" download="${attr(SYL_PDF.en.name)}" target="_blank" rel="noopener">英语大纲</a>
            <a href="${attr(SYL_PDF.maj.href)}" download="${attr(SYL_PDF.maj.name)}" target="_blank" rel="noopener">专业大纲</a>
          </div>
        </div>
        <div class="hh-right">
          <div class="ring" style="--p:${totalQ > 0 ? Math.round(totalDone/totalQ*100) : 0}">
            <div class="ring-in">
              <b>${totalQ > 0 ? Math.round(totalDone/totalQ*100) + "%" : "--"}</b>
              <span>题库进度</span>
            </div>
          </div>
          <div class="hh-stats">
            <div><b>${totalDone}</b><span>累计做题</span></div>
            <div><b>${acc == null ? "—" : acc + "%"}</b><span>正确率</span></div>
            <div><b>${wrongCount}</b><span>错题数</span></div>
            <div><b>${favCount}</b><span>收藏数</span></div>
          </div>
        </div>
      </section>

      <!-- 今日任务 -->
      <section class="home-today">
        <div class="section-title">今日任务</div>
        <div class="today-card">
          <div class="today-main">
            <div class="today-label">今日已完成</div>
            <div class="today-num">${todayDone}<i>/30</i></div>
            <div class="bar light"><i style="width:${Math.min((todayDone / 30) * 100, 100)}%"></i></div>
          </div>
          <div class="today-side">
            <button class="btn btn-accent btn-block" data-act="daily" type="button">${todayDone > 0 && todayDone < 30 ? "继续30题" : "今日30题"}</button>
            <button class="btn btn-ghost btn-block" data-act="due" type="button">到期错题 ${due || 0}</button>
            <button class="btn btn-ghost btn-block" data-act="last" type="button">${last ? "继续上次" : "综合练习"}</button>
          </div>
        </div>
        <div class="week-stat">
          <span>🔥 连续打卡 <b>${streakN}</b> 天</span>
          <span>本周做 <b>${weekN}</b> 题</span>
          <span>本周正确率 <b>${weekAcc == null ? "—" : weekAcc + "%"}</b></span>
        </div>
      </section>

      ${buildWeakPoints()}

      <!-- 快捷入口 -->
      <section>
        <div class="quick-3">
          <button class="qi" data-nav="learn" type="button"><span class="ico"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.4 1 2.3h6c0-.9.4-1.8 1-2.3A7 7 0 0 0 12 2z"/></svg></span>学习一刻</button>
          <button class="qi" data-nav="formula" type="button"><span class="ico"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 4H6l6 8-6 8h12"/></svg></span>公式速查</button>
          <button class="qi" data-nav="words" type="button"><span class="ico">${iconType()}</span>背单词</button>
          <button class="qi" data-nav="mock" type="button"><span class="ico"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 13h6"/><path d="M9 17h6"/></svg></span>模拟考</button>
          <button class="qi" data-nav="bank" type="button"><span class="ico"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg></span>章节 / 顺序</button>
          <button class="qi" data-nav="schools" type="button"><span class="ico"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-6h6v6"/></svg></span>院校查询</button>
        </div>
      </section>

      <!-- 按大纲：三卷学习进度 -->
      <section>
        <div class="section-title">按大纲备考 <span class="muted" style="font-weight:400;font-size:12px">公共两科各 150 · 专业合卷 300</span></div>
        ${outlineCard({
          title: "高等数学",
          sub: "一元微积分 · 常微分方程",
          score: 150,
          minutes: 120,
          typesHtml: typePill(SYL_MATH),
          progLabel: "已练 " + mathP.done + " / " + mathP.total + " 题",
          progText: (mathP.acc == null ? "正确率 —" : "正确率 " + mathP.acc + "%"),
          pct: mathP.pct,
          plan: "math-full",
          subjectNav: "bank",
          subjectName: "高等数学",
          barCls: "sub-math",
          pdf: SYL_PDF.math.href,
          pdfName: SYL_PDF.math.name
        })}
        ${outlineCard({
          title: "英语",
          sub: "词汇语法 · 阅读 · 翻译 · 写作",
          score: 150,
          minutes: 120,
          typesHtml: typePill(SYL_EN),
          progLabel: "已练 " + enP.done + " / " + enP.total + " 题",
          progText: (enP.acc == null ? "正确率 —" : "正确率 " + enP.acc + "%"),
          pct: enP.pct,
          plan: "english-full",
          subjectNav: "bank",
          subjectName: "英语",
          barCls: "sub-en",
          pdf: SYL_PDF.en.href,
          pdfName: SYL_PDF.en.name
        })}
        ${outlineCard({
          title: "专业基础综合课（合卷）",
          sub: "电工电子 + C语言 + 计算机网络 · 各100分",
          score: 300,
          minutes: 150,
          metaLabel: "合卷 150 分钟",
          typesHtml: typePill(SYL_MAJ),
          progLabel: "三科合计进度（按 100 分权重）",
          progText: majP.acc == null ? "正确率 —" : "正确率 " + majP.acc + "%",
          pct: majP.pct,
          plan: "major-combined",
          subjectNav: "bank",
          barCls: "sub-maj",
          pdf: SYL_PDF.maj.href,
          pdfName: SYL_PDF.maj.name
        })}
      </section>

      <div class="disclaimer">本站为个人学习工具，非广西招生考试院官方平台。题型与分值以 2027 官方大纲为准。</div>
    `;
  }

  function iconStar() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  }
  function iconBook() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>';
  }
  function iconClock() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
  }
  function iconChart() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 14l4-4 4 3 5-7"/></svg>';
  }
  function iconType() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>';
  }
  function iconFile() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
  }
  // 统计小图标：题库顶部三项统计原来用 📚✅🎯 emoji，和全站线性图标风格打架
  function miniIcon(paths) {
    return '<svg class="stat-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
  }
  var ICON_BOOK = miniIcon('<path d="M2 4h6a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a3 3 0 0 0-3 3v13a3 3 0 0 1 3-3h6z"/>');
  var ICON_CHECK = miniIcon('<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.6 2.6L16 9.7"/>');
  var ICON_TARGET = miniIcon('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>');

  /* ========== 题库首页 ========== */
  function isSubjective(q) {
    const t = (q && q.type) || "";
    return t === "calc" || t === "apply" || t === "translate" || t === "write";
  }
  function objSubLabel(q) {
    return isSubjective(q) ? "主观题" : "客观题";
  }
  function viewBank() {
    setTitle("题库", false);
    const doneIds = new Set(state.attempts.map((a) => a.questionId).filter(Boolean));
    const allSubjNames = ["高等数学","英语","电工电子技术基础","C语言程序设计","计算机网络基础"];
    const totalQ = allSubjNames.reduce(function (s, n) { return s + (subjStat(n).total || 0); }, 0) || totalQuestions();
    const totalDone = doneIds.size;
    const okN = state.attempts.filter((a) => a.correct).length;
    const acc = state.attempts.length ? Math.round((okN / state.attempts.length) * 100) : null;
    const groups = [
      { title: "公共基础课（各 150 分）", names: ["高等数学", "英语"] },
      { title: "专业基础综合课（合卷 300 分）", names: ["电工电子技术基础", "C语言程序设计", "计算机网络基础"] },
    ];
    return (
      '<div class="card" style="display:flex;text-align:center;padding:16px;margin-bottom:16px">' +
      '<div style="flex:1"><div style="font-size:22px;font-weight:700">' + (totalQ == null ? "—" : totalQ) + '</div><div class="bank-stat-label">' + ICON_BOOK + '总题数</div></div>' +
      '<div style="flex:1;border-left:1px solid var(--border)"><div style="font-size:22px;font-weight:700">' + totalDone + '</div><div class="bank-stat-label">' + ICON_CHECK + '已练习</div></div>' +
      '<div style="flex:1;border-left:1px solid var(--border)"><div style="font-size:22px;font-weight:700">' + (acc == null ? "—" : acc + "%") + '</div><div class="bank-stat-label">' + ICON_TARGET + '正确率</div></div>' +
      '</div>' +
      groups.map(function (g) {
        return (
          '<div class="section-title">' + esc(g.title) + "</div>" +
          g.names.map(function (n) {
            const p = subjStat(n);
            const m = subjOf(n);
            return (
              '<button class="bank-subject hoverable ' + m.cls + '" data-act="subject" data-name="' + attr(n) + '" type="button" style="display:block;padding:14px;border-radius:12px;margin-bottom:8px;text-align:left;width:100%;background:var(--card);border:1px solid var(--border);transition:all .2s ease">' +
              '<div style="display:flex;align-items:center;gap:12px">' +
              '<div style="width:40px;height:40px;border-radius:10px;background:' + (m.color || "#2563EB") + '20;color:' + (m.color || "#2563EB") + ';display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:700;flex-shrink:0">' + esc(m.short[0]) + '</div>' +
              '<div style="flex:1;min-width:0">' +
              '<div style="font-size:15px;font-weight:600">' + esc(m.short) + '</div>' +
              '<div style="font-size:12px;color:var(--text-sub);margin-top:2px">' + p.total + " 题 · 已练 " + p.done + "</div>" +
              '</div>' +
              '<div style="flex-shrink:0;display:flex;flex-direction:column;align-items:flex-end;gap:2px">' +
              '<span style="font-size:12px;color:var(--text-sub)">' + (p.pct || 0) + '%</span>' +
              '<span style="font-size:12px;color:' + (m.color || "#2563EB") + ';font-weight:600">开始刷题 ›</span>' +
              '</div>' +
              '</div>' +
              '<div class="bar" style="margin-top:10px;height:5px"><i style="width:' + (p.pct || 0) + '%;background:' + (m.color || "#2563EB") + ';border-radius:3px"></i></div>' +
              '</button>'
            );
          }).join("")
        );
      }).join("")
    );
  }

  // 进入科目页时确保该科目题库已加载；加载中/失败通过 state 标志位驱动视图
  function ensureSubjectBank(name) {
    if (!window.loadSubjectBank) return;
    const hasQs = Q.some((q) => q.subject === name);
    if (hasQs || (window.isSubjectBankLoaded && window.isSubjectBankLoaded(name))) return;
    state._bankLoading = state._bankLoading || {};
    state._bankError = state._bankError || {};
    if (state._bankLoading[name] || state._bankError[name]) return;
    state._bankLoading[name] = true;
    render();
    window.loadSubjectBank(name).then(function () {
      state._bankLoading[name] = false;
      state._bankError[name] = false;
      // 走统一的 data-ready 路径重建题库快照后再渲染（Q 快照/科目计数缓存才会刷新）
      try { window.dispatchEvent(new CustomEvent("gxzsb:data-ready")); } catch (e) { render(); }
    }).catch(function () {
      state._bankLoading[name] = false;
      state._bankError[name] = true;
      render();
    });
  }

  function viewSubject(name) {
    if (!SUBJ[name]) {
      setTitle("未找到科目", true);
      return `<div class="empty">未找到「${esc(name)}」相关科目
        <div><button class="btn btn-primary btn-sm" data-nav="bank" type="button">返回题库</button></div>
      </div>`;
    }
    setTitle(name, true);
    const m = subjOf(name);
    const p = subjStat(name);
    const chs = chapterList().filter((c) => c.subject === name);
    const f = state.filters;
    const qOf = Q.filter((q) => q.subject === name);
    // #39 题型筛选按科目隔离：英语的「阅读填空/翻译/写作」等切到数学等科目时不应残留致 0 题。
    // 仅在本科目题库已加载（qOf 非空）时清洗不兼容的 type；难度/状态/客观主观为跨科通用筛选，保留。
    if (qOf.length && Array.isArray(f.type) && f.type.length) {
      const validTypes = new Set(qOf.map((q) => q.typeLabel).filter(Boolean));
      const cleanedType = f.type.filter((tp) => validTypes.has(tp));
      if (cleanedType.length !== f.type.length) {
        f.type = cleanedType;
        save("gxzsb.filters", f);
      }
    }
    const bankLoading = state._bankLoading && state._bankLoading[name];
    const bankError = state._bankError && state._bankError[name];
    // 题库尚未加载完成时，主动触发加载并展示加载/失败状态
    if (!qOf.length && !bankLoading && !bankError && window.loadSubjectBank &&
        !(window.isSubjectBankLoaded && window.isSubjectBankLoaded(name))) {
      ensureSubjectBank(name);
    }
    let filtered = qOf;
    if (f.diff.length) filtered = filtered.filter((q) => f.diff.includes(q.difficultyLabel));
    if (f.type.length) filtered = filtered.filter((q) => f.type.includes(q.typeLabel));
    if (f.status.includes("未做")) {
      const done = new Set(state.attempts.map((a) => a.questionId));
      filtered = filtered.filter((q) => !done.has(q.id));
    }
    if (f.status.includes("做错")) filtered = filtered.filter((q) => state.wrong[q.id]);
    if (f.status.includes("收藏")) filtered = filtered.filter((q) => state.fav[q.id]);
    if (f.kind && f.kind.length === 1) {
      if (f.kind.includes("客观题")) filtered = filtered.filter((q) => !isSubjective(q));
      else filtered = filtered.filter((q) => isSubjective(q));
    }

    // 按难度从易到难排序：基础(1)→强化(2)→冲刺(3)
    filtered = filtered.sort((a, b) => (a.difficulty || 1) - (b.difficulty || 1));

    const chip = (kind, val, label) =>
      `<button class="chip ${f[kind].includes(val) ? "is-active" : ""}" data-act="filter" data-kind="${kind}" data-val="${attr(val)}" type="button">${label}</button>`;

    // 筛选分组
    const diffChips = ["基础", "强化", "冲刺"].filter((d) => qOf.some((q) => q.difficultyLabel === d)).map((d) => chip("diff", d, d)).join("");
    // 动态从题库提取所有题型，避免硬编码漏掉新题型（如高数的"解答"题）
    const allTypes = [...new Set(qOf.map((q) => q.typeLabel).filter(Boolean))];
    const typeOrder = ["单选", "判断", "填空", "计算", "解答", "应用", "阅读", "阅读填空", "翻译", "写作", "策略"];
    const typeChips = allTypes.sort((a, b) => {
      const ia = typeOrder.indexOf(a), ib = typeOrder.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    }).map((t) => chip("type", t, t)).join("");
    const statusChips = ["未做", "做错", "收藏"].map((s) => chip("status", s, s)).join("");
    const kindChips = ["客观题", "主观题"].map((k) => chip("kind", k, k)).join("");

    return `
      <div class="card" style="padding:16px;display:flex;justify-content:space-between;align-items:center">
        <div>
          <div style="font-size:20px;font-weight:700">${esc(name)}</div>
          <div class="muted" style="font-size:12px;margin-top:2px">${m.score}分 · ${p.total}题</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:24px;font-weight:700;color:var(--primary)">${p.done}<span style="font-size:12px;color:var(--text-sub)">/${p.total}</span></div>
          <div class="muted" style="font-size:11px">正确率 ${p.acc == null ? "—" : p.acc + "%"}</div>
        </div>
      </div>

      <div class="card" style="padding:12px 16px">
        <div style="font-size:12px;color:var(--text-sub);margin-bottom:8px">难度</div>
        <div class="chip-row" style="margin-bottom:12px">${diffChips}</div>
        <div style="font-size:12px;color:var(--text-sub);margin-bottom:8px">题型</div>
        <div class="chip-row" style="margin-bottom:12px">${typeChips}</div>
        <div style="font-size:12px;color:var(--text-sub);margin-bottom:8px">状态</div>
        <div class="chip-row" style="margin-bottom:12px">${statusChips}</div>
        <div style="font-size:12px;color:var(--text-sub);margin-bottom:8px">类型</div>
        <div class="chip-row">${kindChips}</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid var(--border)">
          <p class="muted" style="font-size:12px;margin:0;flex:1;min-width:0">当前筛选：${[...f.diff, ...f.type, ...f.status, ...(f.kind || [])].join(" + ") || "全部"} · 共 <b>${filtered.length}</b> 题</p>
          ${(f.diff.length || f.type.length || f.status.length || (f.kind || []).length)
            ? '<button class="btn btn-ghost btn-sm" data-act="clear-filter" type="button" style="flex-shrink:0;padding:4px 10px;font-size:12px">清空筛选</button>'
            : ""}
        </div>
      </div>

      ${
        qOf.length > 0 && filtered.length === 0 && (f.diff.length || f.type.length || f.status.length || (f.kind || []).length)
          ? `<div class="card" style="padding:14px 16px;margin-top:12px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
               <div style="font-size:13px;color:var(--text-sub)">当前筛选下没有题目，可放宽条件或清空筛选</div>
               <button class="btn btn-primary btn-sm" data-act="clear-filter" type="button">清空筛选</button>
             </div>`
          : ""
      }

      <div class="section-title">章节练习</div>
      ${
        qOf.length === 0
          ? (bankError
              ? `<div class="card bank-load-err">
                   <div class="bank-load-ico">⚠️</div>
                   <div class="bank-load-txt">「${esc(name)}」题库加载失败</div>
                   <div class="bank-load-sub">请检查网络后重试</div>
                   <button class="btn btn-primary btn-sm" data-act="subject-retry" data-name="${attr(name)}" type="button">重新加载</button>
                 </div>`
              : `<div class="card bank-loading">
                   <div class="bank-loading-bar"><i></i><i></i><i></i></div>
                   <div class="bank-loading-txt">正在加载「${esc(name)}」题库…</div>
                 </div>`)
          : `<div class="card chapter-grid" style="padding:0">
        ${
          chs.length
            ? chs
                .map(
                  (c) => `<button class="list-row" data-act="chapter" data-id="${attr(c.id)}" type="button" style="padding:14px 16px">
                    <span class="dot" style="background:${m.color};flex-shrink:0"></span>
                    <span class="main">
                      <span class="t" style="font-size:14px;font-weight:600">${esc(c.title)}</span>
                      <span class="s" style="font-size:11px;margin-top:4px;display:block">${c.count}题 · 已练 ${c.done}/${c.count}${c.acc == null ? "" : " · 正确率 " + c.acc + "%"}</span>
                      <span style="display:block;height:4px;background:color-mix(in srgb, var(--text) 12%, transparent);border-radius:2px;margin-top:8px;overflow:hidden"><span style="display:block;height:100%;width:${c.count ? (c.done/c.count*100) : 0}%;background:${m.color};border-radius:2px"></span></span>
                    </span>
                    <span class="end" style="flex-shrink:0">›</span>
                  </button>`
                )
                .join("")
            : `<div class="empty">暂无章节数据</div>`
        }
      </div>`
      }

      <div style="margin-top:16px;display:flex;flex-direction:column;gap:10px">
        ${
          qOf.length === 0
            ? '<div class="muted" style="font-size:12px;text-align:center;padding:8px 0">题库加载完成后即可开始练习</div>'
            : `<button class="btn btn-primary btn-block" data-act="seq-practice" data-name="${attr(name)}" type="button" style="height:48px;font-size:15px;font-weight:600">▶ 开始顺序练习（${filtered.length}题）</button>
        <div style="display:flex;gap:8px">
          <button class="btn btn-ghost" data-act="seq-obj" data-name="${attr(name)}" type="button" style="flex:1">客观题</button>
          <button class="btn btn-ghost" data-act="seq-subj" data-name="${attr(name)}" type="button" style="flex:1">主观题</button>
        </div>`
        }
      </div>

      ${
        filtered.length === 0 && (f.diff.length || f.type.length || f.status.length)
          ? `<div class="empty">本章没有「${esc([...f.diff, ...f.type, ...f.status].join("+"))}」的题，试试放宽筛选
            <div><button class="btn btn-ghost btn-sm" data-act="clear-filter" type="button">清空筛选</button></div>
          </div>`
          : ""
      }
    `;
  }

  /* ========== 答题 ========== */
  function startSession(opts) {
    let pool = opts.pool ? opts.pool.slice() : Q.slice();
    if (!opts.pool) {
    if (opts.subject) pool = pool.filter((q) => q.subject === opts.subject);
    if (opts.chapter) pool = pool.filter((q) => q.chapter === opts.chapter);
    if (opts.point) pool = pool.filter((q) => q.knowledgePoint === opts.point);
    if (opts.ids) pool = opts.ids.map(qById).filter(Boolean);
    if (opts.mode === "weak") {
      const w = weakPoints(8).map((x) => x.point);
      const p2 = pool.filter((q) => w.includes(q.knowledgePoint));
      if (p2.length) pool = p2;
    }
    if (opts.onlyWrong) pool = pool.filter((q) => state.wrong[q.id]);
    if (opts.filterKind === "obj") pool = pool.filter((q) => !isSubjective(q));
    if (opts.filterKind === "subj") pool = pool.filter((q) => isSubjective(q));
    // 题型筛选（单选/填空/计算等）。
    // V5.2.5 P0：模考会话（opts.exam）由 exam act 按考纲显式组卷，ids 与题型配比是权威结果，
    // 绝不能再被题库页遗留的 state.filters.type 二次裁剪——否则用户在题库筛过「阅读」后，
    // 数学/专业卷会被滤成 0 题、英语卷仅剩阅读（线上 P0 反馈）。练习/每日/错题等非考试会话仍照常受筛选。
    if (!opts.exam && state.filters && Array.isArray(state.filters.type) && state.filters.type.length) {
      pool = pool.filter((q) => state.filters.type.includes(q.typeLabel));
    }
    if (opts.dueOnly) {
      const dueIds = Object.keys(state.wrong).filter((id) => {
        const w = state.wrong[id];
        return !w.mastered && (w.due || 0) <= Date.now();
      });
      pool = pool.filter((q) => dueIds.includes(q.id));
    }
    }
    // ordered：顺序练习按题库录入顺序稳定取前 N；显式 ids 时保持给定顺序，不再打乱
    let fullPool = null;  // 存完整题库，用于顺序练习自动加载下一组
    if (opts.ids) {
      if (opts.limit) pool = pool.slice(0, opts.limit);
    } else if (opts.ordered) {
      pool = pool.slice().sort((a, b) => (a._ord || 0) - (b._ord || 0));
      fullPool = pool.slice();  // 先存完整题库
      if (opts.limit) pool = pool.slice(0, opts.limit);
    } else if (opts.limit) {
      pool = shuffle(pool).slice(0, opts.limit);
    }

    state.session = {
      title: opts.title || "练习",
      q: pool,
      pool: fullPool,  // 顺序练习存完整题库，用于自动加载下一组
      i: 0,
      sel: null,
      submitted: false,
      results: opts.results || {},
      scores: {},
      flags: {},
      showExp: false,
      start: Date.now(),
      end: opts.minutes ? Date.now() + opts.minutes * 60000 : null,
      exam: opts.exam || null,
      examSubmitted: false,
      lastSeenAt: Date.now(),
      ordered: !!opts.ordered,
      daily: !!opts.daily,
      reviewMode: !!opts.reviewMode,
    };
    // 若已有预填结果，从第一道未做题开始
    if (state.session.results && Object.keys(state.session.results).length) {
      const doneSet = state.session.results;
      const idx = pool.findIndex(function (q) { return !(q.id in doneSet); });
      state.session.i = idx >= 0 ? idx : 0;
      state.session.submitted = idx < 0;
    }
    state.last = { title: opts.title, subject: opts.subject, at: Date.now() };
    save(LS.last, state.last);
    saveSession();
    go("practice");
    render();
  }

  function saveSession() {
    if (!state.session) return;
    try {
      var s = state.session;
      touchSeen();
      var payload = {
        title: s.title, ids: s.q.map(function(q){return q.id;}), i: s.i,
        sel: s.sel, submitted: s.submitted, results: s.results,
        scores: s.scores || null,
        answers: s.answers || null,
        ordered: !!s.ordered, daily: !!s.daily,
        start: s.start || Date.now(),
        end: s.end || null,
        exam: s.exam ? {
          planId: s.exam.planId || null,
          scoreOf: s.exam.scoreOf || null,
          sectionOf: s.exam.sectionOf || null
        } : null,
        examSubmitted: !!s.examSubmitted,
        pausedRemainMs: s.pausedRemainMs || null,
        lastSeenAt: s.lastSeenAt || Date.now(),
        date: localDayKey()
      };
      var raw = JSON.stringify(payload);
      // 每日 30 题单独存放，避免被题库/其它练习覆盖
      if (s.daily) localStorage.setItem("gxzsb.dailySession", raw);
      else localStorage.removeItem("gxzsb.dailySession");
      localStorage.setItem("gxzsb.session", raw);
    } catch(e) { warnStorageOnce("session", e); }
  }

  function touchSeen() {
    const s = state.session;
    if (!s) return;
    const now = Date.now();
    s.lastSeenAt = Math.max(Number(s.lastSeenAt) || 0, now);
  }

  // 本地是否存在未完成的答题草稿（题库加载期间用于显示"恢复中"，避免闪空状态）
  function hasUnfinishedSession() {
    try {
      var raw = localStorage.getItem("gxzsb.session") || localStorage.getItem("gxzsb.dailySession");
      if (!raw) return false;
      var d = JSON.parse(raw);
      if (!d || !Array.isArray(d.ids) || !d.ids.length) return false;
      if (d.results && Object.keys(d.results).length >= d.ids.length) return false;
      if (d.end && !d.examSubmitted && Date.now() > Number(d.end) + 24 * 3600 * 1000) return false;
      return true;
    } catch (e) { return false; }
  }

  function restoreSession(onlyDaily) {
    try {
      if (onlyDaily) {
        var rawD = localStorage.getItem("gxzsb.dailySession");
        if (!rawD) return false;
        var dd = JSON.parse(rawD);
        if (!dd || !dd.daily) return false;
        if (dd.date !== localDayKey()) return false;
        if (dd.results && dd.ids && Object.keys(dd.results).length >= dd.ids.length) return false;
        var qsD = dd.ids.map(qById).filter(Boolean);
        if (!qsD.length) return false;
        state.session = {
          title: dd.title, q: qsD, i: Math.min(dd.i || 0, qsD.length - 1),
          sel: dd.sel, submitted: dd.submitted, results: dd.results || {},
          scores: dd.scores || null,
          answers: dd.answers || null,
          flags: {}, showExp: false, start: dd.start || Date.now(), end: dd.end || null, exam: null,
          examSubmitted: !!dd.examSubmitted,
          lastSeenAt: dd.lastSeenAt || Date.now(),
          ordered: !!dd.ordered, daily: true
        };
        return true;
      }
      var raw = localStorage.getItem("gxzsb.session");
      if (!raw) return false;
      var d = JSON.parse(raw);
      if (!d || !Array.isArray(d.ids)) return false;
      // 已做完就不恢复
      if (d.results && Object.keys(d.results).length >= d.ids.length) return false;
      // 草稿过期清理：考试已结束超过 24h，丢弃
      if (d.end && !d.examSubmitted && Date.now() > Number(d.end) + 24 * 3600 * 1000) {
        try { localStorage.removeItem("gxzsb.session"); } catch(e) {}
        return false;
      }
      var qs = d.ids.map(qById).filter(Boolean);
      if (!qs.length) return false;
      var examRestored = null;
      if (d.exam) {
        var plans = (D.EXAM_PLANS || {});
        examRestored = {
          planId: d.exam.planId || null,
          plan: (d.exam.planId && plans[d.exam.planId]) || d.exam.plan || null,
          scoreOf: d.exam.scoreOf || null,
          sectionOf: d.exam.sectionOf || null
        };
      }
      // #46 暂停冻结的剩余时间：恢复考试时重新起算截止时间（点「继续」即继续计时）
      var restoredEnd = d.end || null;
      var restoredPaused = d.pausedRemainMs || null;
      if (d.exam && restoredPaused > 0 && !restoredEnd) {
        restoredEnd = Date.now() + restoredPaused;
        restoredPaused = null;
      }
      state.session = {
        title: d.title, q: qs, i: Math.min(d.i || 0, qs.length-1),
        sel: d.sel, submitted: d.submitted, results: d.results || {},
        scores: d.scores || null,
        answers: d.answers || null,
        flags: {}, showExp: false, start: d.start || Date.now(),
        end: restoredEnd, exam: examRestored,
        examSubmitted: !!d.examSubmitted,
        pausedRemainMs: restoredPaused,
        lastSeenAt: d.lastSeenAt || Date.now(),
        ordered: !!d.ordered, daily: !!d.daily
      };
      return true;
    } catch(e) { return false; }
  }

  /* ========== 模拟考倒计时 / 交卷 ========== */
  let examTimerId = null;
  function stopExamTimer() {
    if (examTimerId) { clearInterval(examTimerId); examTimerId = null; }
  }
  function examRemainMs() {
    const s = state.session;
    if (!s || !s.end) return null;
    // 系统时间回拨：以 max(now, lastSeenAt) 对齐，剩余时间不会被“变多”
    const nowEff = Math.max(Date.now(), Number(s.lastSeenAt) || 0);
    return s.end - nowEff;
  }
  function formatMMSS(ms) {
    const sec = Math.max(0, Math.ceil(ms / 1000));
    return String(Math.floor(sec / 60)).padStart(2, "0") + ":" + String(sec % 60).padStart(2, "0");
  }
  function tickExamTimer() {
    const s = state.session;
    if (!s || !s.end) { stopExamTimer(); return; }
    touchSeen();
    const remain = examRemainMs();
    const el = document.getElementById("examTimer");
    if (remain == null || remain <= 0) {
      stopExamTimer();
      if (s.exam && !s.examSubmitted) {
        submitExam(true);
      } else {
        s.end = null;
        saveSession();
      }
      return;
    }
    if (el) {
      el.textContent = formatMMSS(remain);
      if (remain <= 5 * 60000) el.classList.add("is-warn");
      else el.classList.remove("is-warn");
    }
  }
  function ensureExamTimer() {
    stopExamTimer();
    const s = state.session;
    if (s && s.end && !s.examSubmitted) {
      tickExamTimer();
      if (state.session && state.session.end && !state.session.examSubmitted) {
        examTimerId = setInterval(tickExamTimer, 1000);
      }
    }
  }
  // V5.2.9 做题页题号圆点：切题/跳题后把当前题圆点横向滚动到可视区中央。
  // 仅处理横向溢出的圆点容器（移动端顶部条）；桌面右侧答题卡为 flex-wrap 不横向滚动，自动跳过。
  function scrollActiveDotIntoView() {
    try {
      document.querySelectorAll(".q-dots").forEach((box) => {
        if (box.scrollWidth <= box.clientWidth + 2) return;
        const now = box.querySelector(".q-dot.now");
        if (!now) return;
        const target = now.offsetLeft - box.clientWidth / 2 + now.clientWidth / 2;
        box.scrollLeft = Math.max(0, target);
      });
    } catch (e) {}
  }
  // 模考交卷前判断某题是否已有作答（基于 answers/当前 sel；模考统一交卷判分，交卷前 results 通常为空）
  function examQuestionAnswered(q, s) {
    if (!q || !s) return false;
    const a = s.answers && s.answers[q.id];
    if (q.type === "reading" && Array.isArray(q.subQuestions)) {
      return !!(a && Array.isArray(a.subs) && a.subs.some((x) => x != null));
    }
    if (q.blanks && Array.isArray(q.blanks)) {
      if (a && Array.isArray(a.blanks) && a.blanks.some((x) => String(x == null ? "" : x).trim() !== "")) return true;
      return q.blanks.some((_, bi) => String(s["sel_" + bi] == null ? "" : s["sel_" + bi]).trim() !== "");
    }
    if (q.type === "translate" || q.type === "write" || q.type === "calc" || q.type === "apply") return true; // 主观题不纳入未答计数
    if (a != null && a !== "") return true;
    return !!(s.sel != null && s.q && s.q[s.i] && s.q[s.i].id === q.id);
  }
  function submitExam(auto) {
    const s = state.session;
    if (!s || !s.exam) return false;
    if (s.examSubmitted) return true;
    // 交卷前未答数：基于作答记录（answers/当前 sel）；主观题（翻译/写作/解答/应用）不纳入弹窗计数
    let unfilled0 = 0;
    s.q.forEach((q) => {
      if (!isSubjective(q) && !examQuestionAnswered(q, s)) unfilled0++;
    });
    const doSubmit = function () {
      // 交卷前把当前题最后一次选择落入 answers（最后一题可能未经 nextQ 保存）
      try {
        const cq = s.q[s.i];
        if (cq && s.sel != null && cq.type !== "reading" && !cq.blanks) {
          s.answers = s.answers || {};
          s.answers[cq.id] = s.sel;
        }
      } catch (e) {}
      let unfilled = 0;
      s.q.forEach((q) => {
        if (!(q.id in s.results)) {
          // 范文学习类（翻译/写作）：未看也算过，不扣分
          if (q.type === "translate" || q.type === "write") {
            s.results[q.id] = true;
          } else {
            // 题组型客观题（阅读 reading / 阅读填空 q.blanks）：交卷统一逐子题/逐空判分
            const g = gradeExamGroup(q, s);
            if (g) {
              s.results[q.id] = g.ok;
              s.scores = s.scores || {};
              s.scores[q.id] = g.ratio;
              // 仅“整组完全未作答”计未答；部分作答但有错由 results=false 进错题，不混为未答
              if (g.answered === 0) unfilled++;
              record(q, g.ok);
            } else if (q.type === "single" || q.type === "judge") {
              // 客观单选/判断：按交卷前保存的作答判分（模考无逐题提交按钮，统一在交卷判）
              const ua = s.answers && s.answers[q.id];
              const ok = ua != null && ansEqual(ua, q.answer);
              s.results[q.id] = ok;
              s.scores = s.scores || {};
              s.scores[q.id] = ok ? 1 : 0;
              if (ua == null) unfilled++; // 仅未作答计未答；答错不计（错题本由 record 处理）
              record(q, ok);
            } else if (isSubjective(q)) {
              // 主观解答/应用（calc/apply；translate/write 已在上方处理）：交卷不自动判分、不进错题本，
              // results=true 仅作“已交卷/待自评”占位（与 translate/write 一致）；报告按 isSubjective
              // 单列“待自评”、不计客观分，回看对照参考答案/步骤，学生自评后再 record。
              s.results[q.id] = true;
              s.pendingSelfEval = s.pendingSelfEval || {};
              s.pendingSelfEval[q.id] = true;
            } else {
              // 普通填空 fill（无 q.blanks）：模考交卷统一走 matchAns 自动判分（与练习 submitQ 一致），
              // 避免数学/专业卷 fill 交卷一律 false/0；答对不进错题，答错/未答按错记录。
              const ua = s.answers && s.answers[q.id];
              const val = ua != null ? String(ua) : "";
              if (val.trim() !== "") {
                const ok = matchAns(q, val);
                s.results[q.id] = ok;
                s.scores = s.scores || {};
                s.scores[q.id] = ok ? 1 : 0;
                record(q, ok);
              } else {
                s.results[q.id] = false;
                unfilled++;
                record(q, false);
              }
            }
          }
        }
      });
      s.examSubmitted = true;
      s.unansweredAtSubmit = unfilled;
      s.end = null;
      stopExamTimer();
      saveExamHistory(s);
      // 交卷成功：清除草稿，避免下次启动又自动跳回本场
      try {
        localStorage.removeItem("gxzsb.session");
        localStorage.removeItem("gxzsb.dailySession");
      } catch(e) {}
      if (auto) toastLite("考试时间到，已自动交卷" + (unfilled ? "（" + unfilled + " 道未答按错）" : ""));
      go("report");
      render();
      return true;
    };
    if (!auto && unfilled0 > 0) {
      confirmModal("确认交卷", "还有 " + unfilled0 + " 题未作答，确认交卷？未答题将按错误计分。", doSubmit, { okText: "确认交卷" });
      return false;
    }
    return doSubmit();
  }

  function viewPractice() {
    const s = state.session;
    if (!s || !s.q.length) {
      setTitle("练习", true);
      // 题库尚未加载完但本地有未完成的答题草稿：显示恢复中，不闪"没有可练习的题目"
      if (hasUnfinishedSession()) {
        return '<div class="practice-restore"><div class="practice-restore-spin">⟳</div><div class="practice-restore-txt">正在恢复上次答题…</div></div>';
      }
      // 题库脚本还在异步加载：显示加载中，而不是误报"没有可练习的题目"
      if (typeof window !== "undefined" && !window.GXZSB_DATA_READY) {
        return '<div class="practice-restore"><div class="practice-restore-spin">⟳</div><div class="practice-restore-txt">题库加载中，马上就好…</div></div>';
      }
      return `<div class="empty">没有可练习的题目<div><button class="btn btn-primary" data-nav="home" type="button">回首页</button></div></div>`;
    }
    const q = s.q[s.i];
    // 保护：如果当前题不存在（i越界），直接显示空状态，避免抛异常白屏
    if (!q) {
      return `<div class="empty">没有可练习的题目<div><button class="btn btn-primary" data-nav="home" type="button">回首页</button></div></div>`;
    }
    // 渲染前同步：当前题已答过则强制 submitted，避免恢复 session 后按钮状态错乱
    s.submitted = q.id in s.results;
    setTitle(s.q.length ? `${s.title}` : "练习", true);
    const keys = ["A", "B", "C", "D"];
    // #24 阅读题左右分屏：passage/stem/image 预计算，reading 题移入分屏左列，其余题型保持原顺序
    // V5.2.4 文章标题外层展示：reading 题组与阅读填空(fill)共用 passageHtml；q.title 由题库标题补丁挂载，无标题时不渲染（不影响其他题型）
    const passageTitleHtml = q.title ? `<div class="q-passage-title" style="font-size:15px;font-weight:700;line-height:1.55;margin:0 0 10px;color:var(--text)">${mathHtml(q.title)}</div>` : '';
    const passageHtml = q.passage ? '<div class="q-passage">' + passageTitleHtml + '<div style="font-weight:600;margin-bottom:10px;font-size:13px;color:var(--primary)">📖 阅读文章</div>' + q.passage.split('\n\n').map(p => `<p>${mathHtml(p)}</p>`).join('') + '</div>' : '';
    const stemHtml = isCodeQuestion(q.stem) ? `<div class="q-stem q-code">${mathHtml(q.stem)}</div>` : `<div class="q-stem">${mathHtml(q.stem)}</div>`;
    const imageHtml = q.image ? '<div class="q-img" style="margin:12px 0;text-align:center">' + q.image + '</div>' : '';
    const done = q.id in s.results;
    const exp = ensureExplain(q);
    const wrongN = (state.wrong[q.id] && state.wrong[q.id].n) || 0;
    // 本趟即时反馈：已答数 / 答对数 / 正确率 / 末尾连对
    var answeredN = Object.keys(s.results).length;
    var okRun = 0;
    for (var ri = s.q.length - 1; ri >= 0; ri--) {
      var rid = s.q[ri].id;
      if (!(rid in s.results)) break;
      if (s.results[rid]) okRun++; else break;
    }
    var accRun = answeredN
      ? Math.round((Object.keys(s.results).filter(function (k) { return s.results[k]; }).length / answeredN) * 100)
      : null;

    // V5.2.9 圆点「已作答」视觉态与进度计数共用：仅认真实作答痕迹（已判分 results 在外层优先走 ok/bad）
    const dotAnswered = (qq) => {
      if (qq.id in s.results) return false;
      const a = s.answers && s.answers[qq.id];
      if (qq.type === "reading" && Array.isArray(qq.subQuestions)) {
        return !!(a && Array.isArray(a.subs) && a.subs.some((x) => x != null));
      }
      if (qq.blanks && Array.isArray(qq.blanks)) {
        if (a && Array.isArray(a.blanks) && a.blanks.some((x) => String(x == null ? "" : x).trim() !== "")) return true;
        return qq.blanks.some((_, bi) => String(s["sel_" + bi] == null ? "" : s["sel_" + bi]).trim() !== "");
      }
      if (a != null && a !== "" && !(Array.isArray(a) && !a.length)) return true;
      return !!(s.sel != null && s.q[s.i] && s.q[s.i].id === qq.id);
    };
    // 答题进度（纯展示只读计算，不写会话/不碰判分）：
    // 考试未交卷时分母与「提交试卷（N题未答）」按钮同源——排除 translate/write（考试中无输入、交卷后范文自评），
    // 其余题组按真实作答痕迹计数；练习/测试/交卷回看按 results 已判题数。
    const examLive = !!(s.exam && !s.examSubmitted);
    let progTotal, progDone;
    if (examLive) {
      const countable = s.q.filter((qq) => qq.type !== "translate" && qq.type !== "write");
      progTotal = countable.length || s.q.length;
      progDone = countable.filter((qq) => qq.id in s.results || dotAnswered(qq)).length;
    } else {
      progTotal = s.q.length;
      progDone = answeredN;
    }
    const progPct = progTotal ? Math.max(0, Math.min(100, Math.round((progDone / progTotal) * 100))) : 0;
    // 仅当本卷确实含范文学习题（translate/write）时，答题卡图例才追加虚线说明（数学/专业等卷不显示冗余文案）
    const hasFanwen = examLive && s.q.some((qq) => qq.type === "translate" || qq.type === "write");

    return `
      <div class="practice-head">
      <div class="q-progress-wrap">
        <div class="q-progress" role="progressbar" aria-valuenow="${progPct}" aria-valuemin="0" aria-valuemax="100" aria-label="答题进度"><i style="width:${progPct}%"></i></div>
        <span class="q-progress-pct">${progPct}%</span>
      </div>
      <div class="q-dots q-dots-top" title="点击题号跳转">
        ${s.q
          .map((qq, idx) => {
            const r = s.results[qq.id];
            const isFanwen = examLive && (qq.type === "translate" || qq.type === "write");
            const cls = qq.id in s.results ? (r ? "ok" : "bad") : (examLive && dotAnswered(qq) ? "answered" : "");
            const fanwenCls = isFanwen ? " is-fanwen" : "";
            const tip = isFanwen ? "第" + (idx + 1) + "题 · 范文学习题（交卷后自评，不计入提交进度）" : "第" + (idx + 1) + "题";
            return `<button class="q-dot ${cls}${fanwenCls} ${idx === s.i ? "now" : ""}" data-act="goto" data-i="${idx}" type="button" title="${tip}"></button>`;
          })
          .join("")}
      </div>
      <div class="row-between" style="margin:4px 0 8px;flex-wrap:wrap;gap:4px">
        <span class="muted" style="font-size:12px"><b style="color:${isSubjective(q) ? "var(--warning)" : "var(--success)"}">${objSubLabel(q)}</b> · ${esc(q.subject)} · ${esc(q.knowledgePoint)}</span>
        <span style="display:inline-flex;gap:4px;align-items:center;flex-wrap:wrap;justify-content:flex-end">
          ${s.exam ? "" : '<button class="chip ' + (state.practiceMode === "practice" ? "is-active" : "") + '" data-act="toggle-mode" type="button" style="font-size:11px;padding:2px 8px">' + (state.practiceMode === "practice" ? "✍ 练习中 · 切测试" : "📝 测试中 · 切练习") + "</button>"}
          <span class="mono muted" style="font-size:12px">${examLive ? '<b style="color:var(--primary)">已答 ' + progDone + "/" + progTotal + "</b> · 第 " + (s.i + 1) + " 题" : (s.i + 1) + "/" + s.q.length}${accRun != null ? ' · 本趟正确率 <b style="color:var(--success)">' + accRun + '%</b>' : ""}${s.end ? ' · <span class="exam-timer" id="examTimer">' + formatMMSS(examRemainMs() || 0) + "</span>" : ""}${q.score ? " · " + q.score + " 分" : ""}${(q.type === "translate" || q.type === "write") ? ' · <span style="color:var(--accent,#8b5cf6);font-weight:600">范文学习</span>' : ""}</span>
        </span>
      </div>
      </div>

      <div class="practice-wrap">
      <div>
      <div class="card ${q.type === "reading" ? "reading-card" : ""}">
        ${q.type !== "reading" ? passageHtml + stemHtml + imageHtml : ""}
        ${
          q.type === "reading"
            ? `<div class="reading-split"><div class="reading-passage-col">${passageHtml}${stemHtml}${imageHtml}</div><div class="reading-questions-col">${(q.subQuestions || []).map((sq, sqIdx) => {
                const sqAns = sq.answer;
                return `<div style="margin:20px 0;padding:14px;background:var(--bg-soft);border-radius:10px">
                  <div style="font-weight:600;margin-bottom:10px;font-size:15px">第${sqIdx + 1}题：${mathHtml(sq.stem)}</div>
                  <div class="opts">
                    ${(sq.options || []).map((opt, idx) => {
                      let cls = "opt";
                      const selKey = `sq${sqIdx}_${idx}`;
                      const savedSubs = (s.answers && s.answers[q.id] && Array.isArray(s.answers[q.id].subs)) ? s.answers[q.id].subs : null;
                      if (!s.submitted && (s.sel === selKey || (savedSubs && savedSubs[sqIdx] === idx))) cls += " is-selected";
                      if (done) {
                        if (opt === sqAns) cls += " is-correct";
                        // 模考回看时 reading 的 s.sel 是 {subs:[...]} 对象，错选高亮需同时看 savedSubs 索引
                        else if (s.sel === selKey || (savedSubs && savedSubs[sqIdx] === idx)) cls += " is-wrong";
                      }
                      return `<button class="${cls}" data-act="pick" data-opt="${attr(selKey)}" type="button" ${s.submitted ? "disabled" : ""}>
                        <span class="key">${keys[idx] || idx + 1}</span>
                        <span>${mathHtml(opt)}</span>
                        ${done ? (opt === sqAns ? `<span class="mark">✓ 正确</span>` : s.sel === selKey ? `<span class="mark">✕</span>` : "") : ""}
                      </button>`;
                    }).join("")}
                  </div>
                  ${done ? `<div style="margin-top:8px;font-size:13px;color:var(--primary)">💡 正确答案：<b style="color:var(--success)">${mathHtml(sq.answer)}</b></div>
                  ${sq.evidence ? `<div style="margin-top:6px;padding:8px;background:color-mix(in srgb, var(--primary) 8%, transparent);border-radius:6px;font-size:13px;color:var(--text-sub);line-height:1.6">📖 原文：${mathHtml(sq.evidence)}${sq.evidenceZh ? `<br><span style="color:var(--muted);font-size:12px">译：${mathHtml(sq.evidenceZh)}</span>` : ""}</div>` : ""}` : ""}
                </div>`;
              }).join("")}</div></div>`
            : q.blanks
            ? (q.blanks || []).map((blank, bIdx) => {
                const savedBlanks = (s.answers && s.answers[q.id] && Array.isArray(s.answers[q.id].blanks)) ? s.answers[q.id].blanks : null;
                const userAns = (savedBlanks && savedBlanks[bIdx] != null) ? savedBlanks[bIdx] : (s['sel_' + bIdx] || '');
                const isCorrect = done && matchAns(blank, userAns);
                return `<div style="margin:14px 0;padding:14px;background:var(--bg-soft);border-radius:10px;border-left:3px solid var(--primary)">
                  <div style="font-weight:600;margin-bottom:8px;font-size:14px">空 ${bIdx + 1} / 5</div>
                  <div style="font-size:15px;line-height:1.8;margin-bottom:10px">${mathHtml(blank.context || blank.hint || '')}</div>
                  <input class="fill-input" id="fillInput_${bIdx}" style="width:100%;padding:8px 0;border:none;border-bottom:2px solid var(--border);background:transparent;color:var(--text);font-size:16px;font-weight:500;outline:none" placeholder="输入答案（不超过4个词）" ${s.submitted ? "disabled" : ""} value="${attr(userAns)}" inputmode="text" autocomplete="off" autocapitalize="off" autocorrect="off" />
                  ${done ? `<div style="margin-top:8px;font-size:13px;${isCorrect ? 'color:var(--success)' : 'color:var(--danger)'}">${isCorrect ? '✓ 正确' : '✕'} 答案：<b>${mathHtml(blank.answer)}</b></div>
                  ${blank.evidence ? `<div style="margin-top:6px;padding:8px;background:color-mix(in srgb, var(--primary) 8%, transparent);border-radius:6px;font-size:13px;color:var(--text-sub);line-height:1.6">📖 原文：${mathHtml(blank.evidence)}${blank.evidenceZh ? `<br><span style="color:var(--muted);font-size:12px">译：${mathHtml(blank.evidenceZh)}</span>` : ""}</div>` : ""}` : ""}
                </div>`;
              }).join("")
            : q.type === "single" || q.type === "judge"
            ? (q.options || [])
                .map((opt, idx) => {
                  let cls = "opt";
                  if (!s.submitted && s.sel === opt) cls += " is-selected";
                  if (done) {
                    if (ansEqual(opt, q.answer)) cls += " is-correct";
                    else if (s.sel === opt) cls += " is-wrong";
                  }
                  return `<button class="${cls}" data-act="pick" data-opt="${attr(opt)}" type="button" ${s.submitted ? "disabled" : ""}>
                    <span class="key">${keys[idx] || idx + 1}</span>
                    <span>${mathHtml(opt)}</span>
                    ${done ? (ansEqual(opt, q.answer) ? `<span class="mark">✓</span>` : s.sel === opt ? `<span class="mark">✕</span>` : "") : ""}
                  </button>`;
                })
                .join("")
            : q.type === "translate" || q.type === "write"
            ? (s.exam && !s.examSubmitted
                ? `<div class="mistake-box" style="background:color-mix(in srgb, var(--primary) 12%, transparent);border-left:3px solid var(--primary);padding:12px;border-radius:8px;color:var(--primary);font-size:14px">📝 ${q.type === "translate" ? "翻译题" : "写作题"} · 交卷后查看${q.type === "translate" ? "译文" : "范文"}</div>`
                : `<div class="mistake-box" style="background:color-mix(in srgb, var(--primary) 12%, transparent);border-left:3px solid var(--primary);padding:12px;border-radius:8px;color:var(--primary);font-size:14px">${q.type === "translate" ? "✍️ 翻译题 · 直接看译文学习" : "📝 应用文写作 · 直接看范文学习"}</div>
               <div class="ref-answer" style="margin:10px 0 4px"><b>${q.type === "translate" ? "译文：" : "范文："}</b></div>
               <div class="subj-view" style="background:var(--bg-soft);border:1px dashed var(--border);border-radius:8px;padding:14px;line-height:1.8;white-space:pre-wrap;font-size:15px;color:var(--text)">${mathHtml(String(q.sample && String(q.sample).trim() ? q.sample : (Array.isArray(q.answer) ? q.answer.join(" / ") : q.answer || "见下方解析")))}</div>`)
            : (function () {
                // 下划线式填空：size 按参考答案字符数预估，最小 6、最大 20，避免短答案留白/长答案溢出
                var ansLen = String(Array.isArray(q.answer) ? q.answer[0] : (q.answer || "")).replace(/\s+/g, "").length || 6;
                var sz = Math.max(6, Math.min(20, ansLen + 2));
                return `<label class="muted" style="font-size:12px;font-weight:650">${q.type === "fill" ? "填写答案" : "填写最终结果"}</label>
                   <div style="margin-top:4px"><input class="fill-input" id="fillInput" size="${sz}" ${s.submitted ? "disabled" : ""} value="${attr(s.sel || "")}" inputmode="text" autocomplete="off" autocapitalize="off" autocorrect="off" /></div>`;
              })()
        }

        ${
          done
            ? (function () {
                const ok = !!s.results[q.id];
                const isSubj = q.type === "translate" || q.type === "write";
                const inExam = s.exam && !s.examSubmitted;
                // 模拟考模式：范文学习类不显示反馈
                if (isSubj && inExam) return "";
                // 范文学习模式：直接展示译文/范文，无评分无自评
                if (isSubj) {
                  return `<div role="status" class="feedback ok">✓ 已学习（范文/译文已在上方展示）</div>`;
                }
                // 模考交卷回看：calc/apply 为“待自评”占位（submitExam 写 results=true 仅表示已交卷，并非真实判分），
                // 不能落到通用“✓ 回答正确”；给出参考答案/要点与自评按钮（复用 self-ok/self-bad，支持改判纠正错题本）。
                if (s.exam && s.examSubmitted && (q.type === "calc" || q.type === "apply")) {
                  const assessed = !!(s.selfAssessed && s.selfAssessed[q.id]);
                  const curOk = !!s.results[q.id];
                  const refTxt = String(q.sample || "").trim()
                    || (String(Array.isArray(q.answer) ? q.answer.join(" / ") : (q.answer || ""))
                      + (q.steps && q.steps.length ? " 参考思路：" + q.steps.slice(0, 4).join(" ") : ""));
                  const head = assessed
                    ? `<div role="status" class="feedback ${curOk ? "ok" : "bad"}">${curOk ? "✓ 已自评：答对" : "✕ 已自评：需加强"}</div>`
                    : `<div role="status" class="feedback" style="background:color-mix(in srgb, var(--warning) 12%, transparent);color:var(--warning)">⏳ 主观题待自评（系统不自动判分）· 请对照参考答案与评分要点自评</div>`;
                  const ref = refTxt.trim()
                    ? `<div class="ref-answer"><b>参考答案：</b>${mathHtml(refTxt).slice(0, 900)}</div>`
                    : "";
                  const btns = `<div class="self-assess">
                      <button class="btn btn-primary btn-sm" data-act="self-ok" type="button">我答对了</button>
                      <button class="btn btn-ghost btn-sm" data-act="self-bad" type="button">需加强</button>
                    </div>`;
                  return head + ref + btns;
                }
                // 模拟考模式：只显示对错条，不显示参考答案/自评/错因
                if (inExam) {
                  return `<div role="status" class="feedback ${ok ? "ok" : "bad"}">${ok ? "✓ 回答正确" : "✕ 回答错误"}</div>`;
                }
                const sc = s.scores && s.scores[q.id] != null ? s.scores[q.id] : null;
                // 阅读大题：显示答对了几题/几空
                let readingSummary = "";
                if (q.type === "reading" && q.subQuestions) {
                  const total = q.subQuestions.length;
                  const correct = Math.round(sc * total);
                  readingSummary = `<div style="margin:8px 0;padding:10px;background:color-mix(in srgb, var(--primary) 10%, transparent);border-radius:8px;text-align:center;font-size:15px">
                    答对 <b style="color:var(--primary);font-size:18px">${correct}</b> / ${total} 题 · 得分 ${Math.round(sc*100)}%
                  </div>`;
                  // 答案速览
                  let ansList = q.subQuestions.map((sq, i) => {
                    return `<div style="font-size:13px;padding:4px 0;border-bottom:1px solid var(--border)">第${i+1}题：<b style="color:var(--success)">${sq.answer}</b></div>`;
                  }).join('');
                  readingSummary += `<details style="margin-top:8px"><summary style="font-size:13px;color:var(--text-sub);cursor:pointer">📋 答案速览</summary><div style="margin-top:6px">${ansList}</div></details>`;
                  if (q.passageZh) {
                    const zhParas = q.passageZh.split('\n\n').map(p => `<p style="margin:0 0 10px 0;line-height:1.8">${mathHtml(p)}</p>`).join('');
                    readingSummary += `<details style="margin-top:8px"><summary style="font-size:13px;color:var(--text-sub);cursor:pointer">📖 全文中文翻译</summary><div style="margin-top:8px;padding:12px;background:color-mix(in srgb, var(--primary) 6%, transparent);border-radius:8px;font-size:14px;line-height:1.8;color:var(--text-sub)">${zhParas}</div></details>`;
                  }
                } else if (q.blanks) {
                  const total = q.blanks.length;
                  const correct = Math.round(sc * total);
                  readingSummary = `<div style="margin:8px 0;padding:10px;background:color-mix(in srgb, var(--primary) 10%, transparent);border-radius:8px;text-align:center;font-size:15px">
                    答对 <b style="color:var(--primary);font-size:18px">${correct}</b> / ${total} 空 · 得分 ${Math.round(sc*100)}%
                  </div>`;
                  let ansList = q.blanks.map((b, i) => {
                    return `<div style="font-size:13px;padding:4px 0;border-bottom:1px solid var(--border)">空${i+1}：<b style="color:var(--success)">${b.answer}</b></div>`;
                  }).join('');
                  readingSummary += `<details style="margin-top:8px"><summary style="font-size:13px;color:var(--text-sub);cursor:pointer">📋 答案速览</summary><div style="margin-top:6px">${ansList}</div></details>`;
                  if (q.passageZh) {
                    const zhParas = q.passageZh.split('\n\n').map(p => `<p style="margin:0 0 10px 0;line-height:1.8">${mathHtml(p)}</p>`).join('');
                    readingSummary += `<details style="margin-top:8px"><summary style="font-size:13px;color:var(--text-sub);cursor:pointer">📖 全文中文翻译</summary><div style="margin-top:8px;padding:12px;background:color-mix(in srgb, var(--primary) 6%, transparent);border-radius:8px;font-size:14px;line-height:1.8;color:var(--text-sub)">${zhParas}</div></details>`;
                  }
                }
                // 填空若智能评分有值，同样展示，与 S2「部分 fill」对齐
                const showSmart = isSubj || (sc != null && sc > 0);
                let extra = readingSummary;
                if (showSmart) {
                  const pct = sc == null ? (ok ? 100 : 0) : Math.round(sc * 100);
                  // 主观题无范文时：给出答案 + 参考步骤（steps）作为“参考要点”
                  let refBody = String(q.sample || "");
                  if (!refBody.trim()) {
                    const ansTxt = String(Array.isArray(q.answer) ? q.answer.join(" / ") : q.answer || "");
                    const stepTxt = (q.steps && q.steps.length)
                      ? " 参考思路：" + q.steps.slice(0, 4).join(" ")
                      : "";
                    refBody = (ansTxt ? "答案：" + ansTxt : "见上方「详细解析」") + stepTxt;
                  }
                  extra +=
                    `<div class="smart-grade">智能评分 <b>${pct}%</b></div>` +
                    `<div class="ref-answer"><b>参考答案：</b>${mathHtml(refBody).slice(0, 900)}</div>`;
                } else if (!ok) {
                  extra += `<div class="ref-answer"><b>参考答案：</b>${mathHtml(String(Array.isArray(q.answer) ? q.answer.join(" / ") : q.answer).slice(0, 120))}</div>`;
                }
                const bar = showSmart
                  ? `<div role="status" class="feedback ${ok ? "ok" : "bad"}">${ok ? "✓ 当前判定为答对" : "✕ 当前判定为需加强"}${ok && okRun >= 3 ? ` · 🔥 连对 ${okRun}` : ""}${sc != null ? " · 智能评分 " + Math.round(sc * 100) + "%" : ""}</div>`
                  : `<div role="status" class="feedback ${ok ? "ok" : "bad"}">${ok ? "✓ 回答正确" : "✕ 回答错误"}${ok && okRun >= 3 ? ` · 🔥 连对 ${okRun}` : ""}</div>`;
                const selfBtns = showSmart
                  ? `<div class="self-assess">
                      <button class="btn btn-primary btn-sm" data-act="self-ok" type="button">我答对了</button>
                      <button class="btn btn-ghost btn-sm" data-act="self-bad" type="button">需加强</button>
                    </div>`
                  : "";
                let reasonUi = "";
                if (!ok && state.wrong[q.id]) {
                  const curR = state.wrong[q.id].reason || "";
                  const labels = { concept: "概念不清", calc: "计算失误", read: "审题偏差", formula: "公式记错" };
                  reasonUi =
                    '<div class="reason-pick"><span class="muted" style="font-size:12px">错因</span>' +
                    Object.keys(labels).map(function (r) {
                      return '<button class="chip' + (curR === r ? " is-active" : "") + '" data-act="set-reason" data-r="' + r + '" data-id="' + attr(q.id) + '" type="button">' + labels[r] + "</button>";
                    }).join("") +
                    "</div>";
                }
                return bar + extra + selfBtns + reasonUi;
              })()
            : ""
        }

        ${(s.exam && !s.examSubmitted) ? "" : `
        <div class="explain ${s.showExp && s.submitted ? "is-open" : ""}">
          <button class="explain-toggle" data-act="toggle-exp" type="button"><span>查看解析</span><span class="muted">${s.showExp && s.submitted ? "收起" : "展开"}</span></button>
          <div class="explain-body">
            <div class="explain-block" style="border-left:3px solid var(--success);background:color-mix(in srgb, var(--success) 10%, transparent);padding:12px;border-radius:8px;margin-bottom:12px">
              <h4 style="margin:0 0 6px 0">⚡ 秒懂考点</h4>
              <div class="content" style="font-size:15px">
                ${(function(){
                  var line = (q.steps || []).map(function(x){ return String(x); }).filter(function(x){ return /^【(秒懂考点|核心考点|考点)】/.test(x.trim()); })[0];
                  var txt = line ? line.replace(/^【[^】]*】/, "").trim() : "";
                  if (txt) return mathHtml(txt);
                  return "本题考 <strong style=\"color:var(--success)\">" + esc(q.knowledgePoint || q.subject) + "</strong>";
                })()}
              </div>
              <div class="muted" style="font-size:12px;margin-top:6px">考点：${esc(q.knowledgePoint || q.subject)} · 难度：${esc(q.difficultyLabel)} · 正确答案：<strong style="color:var(--success);font-size:15px">${mathHtml(Array.isArray(q.answer) ? q.answer.join(" / ") : q.answer)}</strong></div>
            </div>
            <details class="explain-block" style="border-left:3px solid #3b82f6" open>
              <summary style="cursor:pointer;font-weight:bold;padding:8px 0">📖 详细解析（点击展开）</summary>
              <div class="content">
            ${
              (function(){
                var hasSteps = (q.steps || []).length > 0;
                var fullLines = String(exp || "").split("\n").filter(function(l){ return l.trim(); });
                var stepsTxt = hasSteps ? q.steps.join("") : "";
                var fullTxt = fullLines.join("");
                // 若完整解析并不比分步更丰富（只是同一段文字），就不重复展示
                var duplicate = hasSteps && fullTxt.replace(/\s/g,"").length <= stepsTxt.replace(/\s/g,"").length + 40;
                // 外层去重：分步速览剔除①顶部“秒懂考点”块已展示的考点行；②与下方 scorePoints 评分要点
                // 归一化后互为覆盖的重复步骤（#29 回填的 scorePoints 多由 steps 去前缀派生）。保留独有讲解。
                var normStepLine = function(s){
                  return String(s || "").replace(/^【[^】]*】/, "").replace(/[\s，。、；：？！,.;:!?（）()【】\[\]“”‘’\-_/\\]/g, "").toLowerCase();
                };
                var spNorm = (q.scorePoints || []).map(normStepLine).filter(Boolean);
                var visibleSteps = (q.steps || []).filter(function(s){
                  var raw = String(s || "").trim();
                  if (/^【(秒懂考点|核心考点|考点)】/.test(raw)) return false;
                  if (!spNorm.length) return true;
                  var a = normStepLine(raw);
                  if (a.length < 8) return true;
                  return !spNorm.some(function(b){
                    if (b.length < 8) return false;
                    if (a === b || b.includes(a)) return true;
                    return a.includes(b) && b.length >= a.length * 0.6;
                  });
                });
                var head = 'margin:12px 0 6px;font-size:12px;font-weight:700;letter-spacing:.5px;color:var(--text-sub)';
                var out = "";
                if (visibleSteps.length) out += '<p style="' + head + '">⚡ 分步速览</p>' + visibleSteps.map(fmtExpLine).join("");
                if (fullLines.length && !duplicate) out += '<p style="' + head + '">📘 完整解析</p>' + fullLines.map(fmtExpLine).join("");
                return out;
              })()
            }
            ${q.model ? `<p><strong>建模：</strong>${esc(q.model)}</p>` : ""}
            ${q.sample ? `<p><strong>范文/译文：</strong></p><div>${esc(q.sample).replace(/\n/g,"<br/>")}</div>` : ""}
            ${(q.scorePoints||[]).length ? `<p><strong>评分要点：</strong></p>${q.scorePoints.map(function(x){return "• "+esc(x);}).join("<br/>")}` : ""}
              </div>
            </details>
            <details class="explain-block" style="border-left:3px solid #f59e0b">
              <summary style="cursor:pointer;font-weight:bold;padding:8px 0">⚠️ 避坑指南（新手必看）</summary>
              <div class="content">
                ${(q.pitfalls || []).length ? q.pitfalls.map(function(p){return `<p style="color:var(--warning);margin:4px 0">• ${mathHtml(String(p)).replace(/\n/g,"<br/>")}</p>`;}).join("") : '<p style="color:var(--warning)">• 看清题目问的是什么</p>'}
                ${wrongN ? `<p style="color:var(--error)">• 你曾错这道题 ${wrongN} 次，务必巩固</p>` : ""}
              </div>
            </details>
            <div class="explain-block"><h4>AI 深度解析</h4>
              <div class="content" style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn btn-primary btn-sm" data-act="ai-deepseek" data-id="${attr(q.id)}" type="button">DeepSeek 解析</button>
                <button class="btn btn-ghost btn-sm" data-act="ai-doubao" data-id="${attr(q.id)}" type="button">豆包解析</button>
                <button class="btn btn-ghost btn-sm" data-act="ai-copy" data-id="${attr(q.id)}" type="button">复制题目</button>
                <button class="btn btn-ghost btn-sm" data-act="share-q" data-id="${attr(q.id)}" type="button">分享</button>
                <button class="btn btn-ghost btn-sm" data-act="copy-exp" type="button">一键复制解析</button>
                <button class="btn btn-ghost btn-sm" data-act="print-q" type="button">🖨 打印本题</button>
              </div>
              <p class="muted" style="font-size:12px;margin-top:6px">静态解析不够细时，用外部 AI 按题干生成逐步讲解。</p>
            </div>
            <div class="explain-block"><h4>练-查联动</h4>
              <div class="content" style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn btn-ghost btn-sm" data-act="goto-formula" data-subj="${attr(q.subject)}" type="button">查看公式</button>
                <button class="btn btn-ghost btn-sm" data-act="prac-point" data-p="${attr(q.knowledgePoint)}" type="button">同考点练题</button>
              </div>
            </div>
            <div class="explain-block"><h4>我的笔记</h4>
              <textarea class="note-input" id="noteInput">${esc(state.notes[q.id] || "")}</textarea>
              <button class="btn btn-ghost btn-sm" data-act="save-note" data-id="${attr(q.id)}" type="button" style="margin-top:8px">保存笔记</button>
            </div>
            <div class="explain-block"><h4>题目报错</h4>
              <p class="muted" style="font-size:12px;margin:0 0 8px">答案有误、解析不清或题目残缺？点下方按钮反馈，存在本地，定期汇总优化题库。</p>
              <button class="btn btn-ghost btn-sm" data-act="report-question" data-id="${attr(q.id)}" type="button">⚠ 报告此题有问题</button>
            </div>
          </div>
        </div>
        `}
      </div>

      <div class="q-actions">
        <div class="q-nav-row">
          <button class="btn btn-ghost" data-act="prev" type="button">上一题</button>
          <button class="btn btn-ghost" data-act="fav" type="button">${state.fav[q.id] ? "★ 已收藏" : "☆ 收藏"}</button>
          <button class="btn btn-ghost" data-act="next" type="button">${s.i >= s.q.length - 1 ? "完成" : "下一题"}</button>
          ${s.exam || s.submitted || q.type === "translate" || q.type === "write" ? "" : `<button class="btn btn-primary" data-act="submit" type="button">提交</button>`}
        </div>
        ${
          s.exam && !s.examSubmitted
            ? `<button class="btn btn-accent btn-block" data-act="submit-exam" type="button" style="margin-top:10px;font-size:16px;padding:14px 0;font-weight:700">
                 📝 提交试卷${(() => { let n=0; s.q.forEach(q => { if (!(q.id in s.results) && q.type !== "translate" && q.type !== "write") n++; }); return n > 0 ? `（${n}题未答）` : ""; })()}
               </button>`
            : ""
        }
        ${
          s.exam && !s.examSubmitted
            ? `<div style="display:flex;gap:8px;margin-top:8px">
                 <button class="btn btn-ghost btn-sm" data-act="pause-exam" type="button" style="flex:1">⏸ 暂停保存</button>
                 <button class="btn btn-ghost btn-sm" data-act="exit-exam" type="button" style="flex:1;opacity:.6">放弃本场</button>
               </div>`
            : ""
        }
        <button class="btn btn-ghost btn-block btn-sm shortcut-link" data-act="show-shortcuts" type="button">答题快捷键</button>
      </div>
      </div>
      <aside class="answer-card-panel card" style="padding:12px">
        <div style="font-size:12px;font-weight:750;color:var(--text-sub);margin-bottom:8px;display:flex;justify-content:space-between;align-items:center">
          <span>答题卡</span><span class="mono" style="color:var(--primary);font-weight:700">${progDone}/${progTotal}</span>
        </div>
        <div class="q-dots" style="flex-wrap:wrap;overflow:visible">
          ${s.q
            .map((qq, idx) => {
              const r = s.results[qq.id];
              const isFanwen = examLive && (qq.type === "translate" || qq.type === "write");
              const cls = qq.id in s.results ? (r ? "ok" : "bad") : (examLive && dotAnswered(qq) ? "answered" : "");
              const fanwenCls = isFanwen ? " is-fanwen" : "";
              const tip = isFanwen ? "第" + (idx + 1) + "题 · 范文学习题（交卷后自评，不计入提交进度）" : "第" + (idx + 1) + "题";
              return `<button class="q-dot ${cls}${fanwenCls} ${idx === s.i ? "now" : ""}" data-act="goto" data-i="${idx}" type="button" title="${tip}"></button>`;
            })
            .join("")}
        </div>
        <p class="muted" style="font-size:11px;margin-top:8px">绿=对 · 红=错 · 蓝=已作答 · 灰=未做${hasFanwen ? " · <span style=\"color:var(--accent,#8b5cf6)\">虚线=范文题（交卷后自评，不计入进度）</span>" : ""}</p>
      </aside>
      </div>
    `;
  }

  function isCodeQuestion(stem) {
    // 检测题目是否是代码题——有分号、大括号、printf等特征
    return /[;{}]|printf|scanf|int |char |return |#include/.test(stem);
  }

  function matchAns(q, user) {
    const u = normAns(user);
    if (!u) return false;
    const list = [].concat(q.answer || [], q.accept || []);
    return list.some((a) => normAns(a) === u);
  }

  // 模考交卷统一判分：reading 题组按子题、阅读填空(q.blanks)按空；返回 {ok, ratio, answered}。
  // 仅用于模考 submitExam；练习模式仍走 submitQ，互不影响。非题组返回 null（维持原布尔逻辑）。
  function gradeExamGroup(q, s) {
    const ans = (s && s.answers && s.answers[q.id]) || null;
    if (q.type === "reading" && Array.isArray(q.subQuestions)) {
      const subs = q.subQuestions;
      const saved = ans && Array.isArray(ans.subs) ? ans.subs : [];
      let correct = 0, answered = 0;
      subs.forEach((sq, i) => {
        const oi = saved[i];
        if (oi == null || !sq.options) return;
        answered++;
        if (sq.options[oi] === sq.answer) correct++;
      });
      return { ok: correct === subs.length, ratio: subs.length ? correct / subs.length : 0, answered };
    }
    if (q.blanks && Array.isArray(q.blanks)) {
      const blanks = q.blanks;
      const saved = ans && Array.isArray(ans.blanks) ? ans.blanks : [];
      let correct = 0, answered = 0;
      blanks.forEach((b, i) => {
        const val = (saved[i] == null ? "" : String(saved[i])).trim();
        if (!val) return;
        answered++;
        if (matchAns(b, val)) correct++;
      });
      return { ok: correct === blanks.length, ratio: blanks.length ? correct / blanks.length : 0, answered };
    }
    return null;
  }

  function submitQ() {
    const s = state.session;
    if (!s || s.submitted) return;
    const q = s.q[s.i];
    const t = q.type;
    if (t === "single" || t === "judge") {
      if (s.sel == null) { toastLite("请先选择一个选项"); return; }
      const ok = ansEqual(s.sel, q.answer);
      s.submitted = true;
      s.results[q.id] = ok;
      s.showExp = true;
      record(q, ok);
    } else if (t === "reading") {
      // 阅读理解大题：5道子题逐题判分
      const subs = q.subQuestions || [];
      let correct = 0;
      for (let i = 0; i < subs.length; i++) {
        const btns = document.querySelectorAll(`[data-act="pick"][data-opt^="sq${i}_"]`);
        let chosenIdx = -1;
        btns.forEach((b, idx) => { if (b.classList.contains("is-selected")) chosenIdx = idx; });
        if (chosenIdx < 0) { toastLite(`请完成第${i+1}题`); return; }
        const chosen = subs[i].options[chosenIdx];
        if (chosen === subs[i].answer) correct++;
      }
      const ok = correct === subs.length;
      s.submitted = true;
      s.results[q.id] = ok;
      s.scores = s.scores || {};
      s.scores[q.id] = correct / subs.length;
      s.showExp = true;
      record(q, ok);
    } else if (q.blanks) {
      // 阅读填空题：5个空逐空判分
      const blanks = q.blanks || [];
      let correct = 0;
      for (let i = 0; i < blanks.length; i++) {
        const box = document.getElementById(`fillInput_${i}`);
        const val = (box ? box.value : "").trim().toLowerCase();
        if (!val) { toastLite(`请填写第${i+1}空`); return; }
        s['sel_' + i] = val;
        if (matchAns(blanks[i], val)) correct++;
      }
      const ok = correct === blanks.length;
      s.submitted = true;
      s.results[q.id] = ok;
      s.scores = s.scores || {};
      s.scores[q.id] = correct / blanks.length;
      s.showExp = true;
      record(q, ok);
    } else if (t === "translate" || t === "write") {
      // 范文学习模式：无需作答，直接标记已看，不进错题本
      s.submitted = true;
      s.results[q.id] = true;
      s.showExp = true;
    } else {
      const box = document.getElementById("fillInput");
      const val = (box ? box.value : s.sel || "").trim();
      if (!val) { toastLite("请先填写答案"); return; }
      s.sel = val;
      let ok = matchAns(q, val);
      let score = ok ? 1 : 0;
      // 部分主观填空：精确比对失败时用要点覆盖率给分，但仍以比对结果为主
      if (!ok && val.length >= 8) {
        const sg = smartGrade(q, val);
        if (sg > 0) score = sg;
      }
      s.scores = s.scores || {};
      s.scores[q.id] = score;
      s.submitted = true;
      s.results[q.id] = ok;
      s.showExp = true;
      record(q, ok);
    }
    s.answers = s.answers || {};
    // 阅读/题组填空的结构化答案已在 pick/input 时写入，避免被最后一次 s.sel 字符串覆盖
    if (s.sel != null && q && q.id != null && q.type !== "reading" && !q.blanks) s.answers[q.id] = s.sel;
    saveSession();
    render();
    // 提交后自动滚到按钮栏，方便立刻点下一题
    try {
      const qa = document.querySelector(".q-actions");
      if (qa) qa.scrollIntoView({ block: "end", behavior: "smooth" });
    } catch (e) {}
    // 自动下一题：开启后延迟1.5秒跳转（最后一题/考试模式不自动跳）
    if (state.autoNext && !s.exam && s.i < s.q.length - 1) {
      setTimeout(function() {
        if (state.session === s && state.session.submitted) {
          nextQ(); saveSession();
        }
      }, 1500);
    }
  }

  function nextQ() {
    const s = state.session;
    if (!s) return;
    if (s.i >= s.q.length - 1) {
      // 模拟考最后一步统一走交卷：未答按错并写入历史
      if (s.exam && !s.examSubmitted) {
        submitExam(false);
        return;
      }
      // 顺序练习：自动加载下一组，而不是直接跳到报告页
      if (s.ordered && s.pool) {
        const doneIds = new Set(s.q.map(q => q.id));
        const nextPool = s.pool.filter(q => !doneIds.has(q.id));
        if (nextPool.length > 0) {
          const batch = nextPool.slice(0, 20);
          s.q = batch;
          s.i = 0;
          s.sel = null;
          s.submitted = false;
          s.showExp = false;
          render();
          window.scrollTo({ top: 0, behavior: 'instant' });
          const shell = document.querySelector('.shell') || document.querySelector('#app');
          if (shell) shell.scrollTop = 0;
          return;
        }
      }
      saveExamHistory(s);
      go("report");
      render();
      return;
    }
    s.i++;
    // 保留每题作答文本，回看/刷新不丢
    s.answers = s.answers || {};
    var _prevQ = s.q[s.i - 1];
    if (s.sel != null && _prevQ && _prevQ.type !== "reading" && !_prevQ.blanks) s.answers[_prevQ.id] = s.sel;
    s.sel = s.answers[s.q[s.i].id] != null ? s.answers[s.q[s.i].id] : null;
    s.submitted = s.q[s.i].id in s.results;
    s.showExp = false;
    // 先滚到顶部，再渲染——这样render()保存的savedScrollY就是0
    window.scrollTo(0, 0);
    render();
    // 渲染后再强制滚一次，双保险
    setTimeout(() => window.scrollTo(0, 0), 50);
  }

  function saveExamHistory(s) {
    if (!s || !s.exam) return;
    try {
      const ids = s.q.map((q) => q.id);
      const answered = ids.filter((id) => id in s.results);
      const ok = answered.filter((id) => s.results[id]).length;
      let got = 0, full = 0;
      ids.forEach((id) => {
        const sc = (s.exam.scoreOf && s.exam.scoreOf[id]) || 1;
        full += sc;
        // 题组型（reading/阅读填空）按子题正确率比例给分；普通题按对错整题给分
        const ratio = (s.scores && s.scores[id] != null) ? s.scores[id] : (s.results[id] ? 1 : 0);
        got += sc * ratio;
      });
      const rec = {
        id: "ex-" + Date.now(),
        title: s.title,
        at: Date.now(),
        ok: ok,
        total: ids.length,
        answered: answered.length,
        acc: ids.length ? Math.round((ok / ids.length) * 100) : 0,
        score: got,
        fullScore: full,
        // 快照：供历史记录逐题回看
        ids: ids,
        results: s.results || {},
        scores: s.scores || null,
        answers: s.answers || null,
        exam: s.exam ? {
          planId: s.exam.planId || null,
          scoreOf: s.exam.scoreOf || null,
          sectionOf: s.exam.sectionOf || null
        } : null
      };
      state.history = [rec].concat(state.history || []).slice(0, 50);
      save(LS.history, state.history);
      scheduleSync();
    } catch (e) {}
  }

  function prevQ() {
    const s = state.session;
    if (!s || s.i === 0) return;
    s.answers = s.answers || {};
    var _curQ = s.q[s.i];
    if (s.sel != null && _curQ && _curQ.type !== "reading" && !_curQ.blanks) s.answers[_curQ.id] = s.sel;
    s.i--;
    s.sel = s.answers[s.q[s.i].id] != null ? s.answers[s.q[s.i].id] : null;
    s.submitted = s.q[s.i].id in s.results;
    s.showExp = false;
    // 先滚到顶部，再渲染——这样render()保存的savedScrollY就是0
    window.scrollTo(0, 0);
    render();
    // 渲染后再强制滚一次，双保险
    setTimeout(() => window.scrollTo(0, 0), 50);
  }

  /* ========== 考纲套卷历史记录 ========== */
  function viewExamHistory() {
    setTitle("答题历史", true);
    const planId = state.examHistoryPlan;
    const list = (state.history || []).filter((h) => h.exam && h.exam.planId === planId);
    const PLAN_TITLES = {"math-full":"高数考纲卷","english-full":"英语考纲卷","public-combined":"文化合卷","major-combined":"专业合卷","full-combined":"全真模拟卷","ee-special":"电工专项","c-special":"C语言专项","net-special":"计网专项"};
    const plan = (D.EXAM_PLANS || {})[planId] || {};
    const planTitle = plan.title || PLAN_TITLES[planId] || planId;
    if (!list.length) {
      return `<div class="empty">还没有考过「${esc(planTitle)}」<div><button class="btn btn-primary" data-act="exam" data-plan="${attr(planId)}" type="button">去考一次</button></div></div>`;
    }
    const scoreColor = (score, full) => {
      const pct = full ? score / full : 0;
      if (pct >= 0.8) return "#16a34a";
      if (pct >= 0.6) return "#ea580c";
      return "#dc2626";
    };
    return `
      <div class="section-title">作答记录</div>
      <div class="exam-stack">
        ${list.map((h, idx) => {
          const d = new Date(h.at);
          const md = (d.getMonth()+1) + "/" + d.getDate();
          const hm = String(d.getHours()).padStart(2,"0") + ":" + String(d.getMinutes()).padStart(2,"0");
          const wrongN = h.total - h.ok;
          const scColor = scoreColor(h.score, h.fullScore);
          const badge = h.acc >= 80 ? '<span style="font-size:10px;padding:2px 8px;border-radius:999px;background:color-mix(in srgb, var(--success) 15%, transparent);color:var(--success);font-weight:600">优秀</span>'
                      : h.acc >= 60 ? '<span style="font-size:10px;padding:2px 8px;border-radius:999px;background:color-mix(in srgb, var(--warning) 15%, transparent);color:var(--warning);font-weight:600">及格</span>'
                      : '<span style="font-size:10px;padding:2px 8px;border-radius:999px;background:color-mix(in srgb, var(--error) 15%, transparent);color:var(--error);font-weight:600">待订正</span>';
          return `<div class="hist-card">
            <div class="hist-top">
              <div class="hist-title">
                <span class="hist-date">${md} ${hm}${idx === 0 ? ' · 最新' : ''}</span>
                ${badge}
              </div>
              <div class="hist-score" style="color:${scColor}">${h.score}<span style="font-size:13px;opacity:0.6">/${h.fullScore}分</span></div>
            </div>
            <div class="hist-meta">${h.ok}/${h.total} 题 · 正确率 ${h.acc}% · 错题 ${wrongN} 道</div>
            <div class="hist-acts">
              <button class="btn btn-ghost btn-sm" data-act="view-history" data-id="${attr(h.id)}" type="button">查看解析</button>
              <button class="btn btn-ghost btn-sm" data-act="exam" data-plan="${attr(planId)}" type="button">重新测试</button>
            </div>
          </div>`;
        }).join("")}
      </div>
    `;
  }

  /* ========== 报告 ========== */
  function viewReport() {
    setTitle("练习报告", true);
    const s = state.session;
    if (!s) return `<div class="empty">暂无报告</div>`;
    const allIds = s.q.map((q) => q.id);
    const answeredIds = allIds.filter((id) => id in s.results);
    const ok = answeredIds.filter((id) => s.results[id]).length;
    // 未答计入总分母与错题
    const total = allIds.length;
    const wrongN = allIds.filter((id) => !(id in s.results) || !s.results[id]).length;
    // 模拟考交卷时会把未答题写入 results=false，故未答数优先取交卷瞬间记录的计数
    const unansN = s.exam && typeof s.unansweredAtSubmit === "number" ? s.unansweredAtSubmit : total - answeredIds.length;
    const acc = total ? Math.round((ok / total) * 100) : 0;
    const sec = Math.round((Date.now() - s.start) / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");

    // 题型 / 科目（模考区分客观自动判分与主观待自评，避免翻译/写作交卷白送满分导致总分虚高）
    const examMode = !!s.exam;
    const by = {};
    let objGot = 0, objFull = 0, subjFull = 0, subjN = 0;
    allIds.forEach((id) => {
      const q = qById(id);
      if (!q) return;
      const k = s.exam && s.exam.sectionOf && s.exam.sectionOf[id] ? s.exam.sectionOf[id].sectionLabel : q.typeLabel;
      by[k] = by[k] || { n: 0, ok: 0, got: 0, full: 0, subj: false };
      by[k].n++;
      const isSubj = isSubjective(q);
      if (isSubj) by[k].subj = true;
      const isOk = id in s.results && !!s.results[id];
      if (isOk) by[k].ok++;
      const sc = (s.exam && s.exam.scoreOf && s.exam.scoreOf[id]) || q.score || 1;
      by[k].full += sc;
      if (isSubj && examMode) {
        // 主观题（翻译/写作/解答/应用）：交卷不自动评分，报告单列“待自评”，不计入客观得分
        subjFull += sc; subjN++;
        return;
      }
      // 题组型（reading/阅读填空）按正确率比例给分；普通题按对错整题给分
      const ratio = (s.scores && s.scores[id] != null) ? s.scores[id] : (isOk ? 1 : 0);
      by[k].got += sc * ratio;
      if (examMode) { objGot += sc * ratio; objFull += sc; }
    });
    const totalFull = (s.exam && s.exam.plan && s.exam.plan.totalScore) || (objFull + subjFull);
    const objGotR = Math.round(objGot * 10) / 10;

    return `
      <div class="card">
        <div class="row-between"><strong>${esc(s.title)}</strong><span class="muted" style="font-size:12px">${mm}:${ss}</span></div>
        <div class="stat-grid" style="margin-top:12px">
          <div class="stat-box"><div class="n">${ok}/${total}</div><div class="l">正确 / 总题</div></div>
          <div class="stat-box"><div class="n">${acc}%</div><div class="l">正确率</div></div>
          <div class="stat-box"><div class="n">${mm}:${ss}</div><div class="l">用时</div></div>
          <div class="stat-box"><div class="n">${wrongN}</div><div class="l">错题（含未答 ${unansN}）</div></div>
        </div>
        ${s.exam ? `
        <div style="margin-top:12px;padding:12px 14px;border-radius:10px;background:color-mix(in srgb, var(--primary) 8%, transparent);border-left:3px solid var(--primary)">
          <div style="display:flex;flex-wrap:wrap;gap:8px 18px;align-items:baseline;font-size:14px">
            <span>客观题得分：<b style="font-size:20px;color:var(--primary)">${objGotR}</b> / ${objFull}</span>
            ${subjN ? `<span style="color:var(--warning);font-weight:600">主观题待自评：${subjFull} 分（${subjN} 题）</span>` : ""}
            <span class="muted" style="font-size:12px">试卷满分 ${totalFull} 分</span>
          </div>
          ${subjN ? `<p class="muted" style="font-size:12px;margin:8px 0 0;line-height:1.6">翻译 / 写作 / 解答等主观题不自动判分；点下方「逐题回看」对照范文与评分要点自评，客观题已按答案自动评分。</p>` : ""}
        </div>` : ""}
      </div>

      <div class="section-title">${s.exam ? "考纲目标对照" : "题型 / 模块"}</div>
      <div class="card">
        ${Object.entries(by)
          .map(([k, r]) => {
            // 模考主观 section（翻译/写作/解答/应用）：不自动评分，进度条显示“待自评”，不标红薄弱
            if (s.exam && r.subj) {
              return `<div class="hbar-row">
                <div class="label">${esc(k)} <span class="muted" style="font-size:11px">主观·待自评</span></div>
                <div class="hbar-track"><div class="hbar-fill" style="width:0%;background:var(--warning)"></div></div>
                <div class="val">待评 ${r.full}</div>
              </div>`;
            }
            const target = s.exam && s.exam.plan && s.exam.plan.sections ? (s.exam.plan.sections.find((x) => x.key === k || x.label === k) || {}).target || r.full : r.full;
            const gap = Math.max(0, target - r.got);
            const weak = target && gap >= target * 0.2;
            return `<div class="hbar-row">
              <div class="label">${esc(k)}</div>
              <div class="hbar-track"><div class="hbar-fill" style="width:${Math.max(3, Math.round((r.got / (r.full || 1)) * 100))}%;background:${weak ? "var(--error)" : "var(--primary)"}"></div></div>
              <div class="val">${Math.round(r.got * 10) / 10}/${target || r.full}</div>
            </div>${weak ? `<p class="muted" style="font-size:12px;margin:0 0 8px">「${esc(k)}」距目标差 ${Math.round(gap * 10) / 10} 分，建议重点补强</p>` : ""}`;
          })
          .join("")}
      </div>

      <div class="section-title">下一步</div>
      <div class="card" style="display:flex;flex-direction:column;gap:8px">
        ${(function () {
          // V5.3.5 公式分批专练：做完一批后在报告页直接续练下一批（末批后循环回第 1 批）。
          // 仅精准分批会话（runFormulaPractice 挂 s.formulaBatch 且 totalBatches>1）显示；
          // 普通练习/模考/兜底随机/小公式（一批即完）均不显示，零影响。
          const fb = s.formulaBatch;
          if (!fb || !fb.subj || !fb.name) return "";
          const info = formulaBatchInfo(fb.subj, fb.name);
          if (!info.totalBatches || info.totalBatches <= 1) return "";
          const nextLabel = (info.nextIndex % info.totalBatches) + 1;
          const isLoop = info.nextIndex === 0 && fb.bi >= info.totalBatches - 1;
          const label = isLoop
            ? "🔁 再练一轮 · 第1/" + info.totalBatches + "批"
            : "➡ 练下一批 · 第" + nextLabel + "/" + info.totalBatches + "批";
          return '<button class="btn btn-primary btn-block" data-act="formula-next-batch" data-subj="' + attr(fb.subj) + '" data-name="' + attr(fb.name) + '" type="button">' + label + "</button>";
        })()}
        ${s.exam ? '<button class="btn btn-primary btn-block" data-act="review-exam" type="button">逐题回看 / 对答案</button>' : ""}
        <button class="btn btn-ghost btn-block" data-act="due" type="button">复习错题</button>
        <button class="btn btn-ghost btn-block" data-act="weak" type="button">薄弱强化</button>
        <button class="btn btn-ghost btn-block" data-nav="home" type="button">返回首页</button>
      </div>
    `;
  }

  /* ========== 模拟考试 ========== */
  // #44 考前时长档位选择（按卷持久化，缺省标准）
  // #43/#46 读取某套卷未完成的考试草稿（内存会话优先，其次 localStorage），供列表显示「继续考试」
  function getExamDraft(planId) {
    try {
      // V5.2.6 草稿完整性：正常未完成考试在开考时一次性组卷，草稿题数=该卷题组总数；
      // 若草稿题数远少于考纲题量（如 V5.2.4 筛选裁剪 bug 残留的残缺会话：英语仅剩 5 篇阅读），
      // 考前页不展示「继续考试」卡，引导用户点底部「开始考试」重新完整组卷。
      // 仅作用于考前页展示层，不触碰 restoreSession / 判分 / 组卷内部。
      const plan = buildExamPlan(D.EXAM_PLANS || {}, planId);
      const expected = plan ? examPlanQuestionCount(plan) : 0;
      const brokenDraft = (total) => expected > 0 && (total || 0) < expected * 0.6;
      const s = state.session;
      if (s && s.exam && !s.examSubmitted && s.exam.planId === planId) {
        const total = s.q ? s.q.length : 0;
        if (brokenDraft(total)) return null;
        return { answered: Object.keys(s.results || {}).length, total, paused: !!s.pausedRemainMs };
      }
      const raw = localStorage.getItem("gxzsb.session");
      if (!raw) return null;
      const d = JSON.parse(raw);
      if (!d || !d.exam || d.exam.planId !== planId || d.examSubmitted) return null;
      if (d.results && d.ids && Object.keys(d.results).length >= d.ids.length) return null;
      const total = (d.ids || []).length;
      if (brokenDraft(total)) return null;
      return { answered: Object.keys(d.results || {}).length, total, paused: !!d.pausedRemainMs };
    } catch (e) { return null; }
  }
  const EXAM_META = {
    "math-full": { label: "高数考纲卷", color: "#3B82F6", icon: "数", tagline: "单选 / 填空 / 计算 / 应用" },
    "english-full": { label: "英语考纲卷", color: "#8B5CF6", icon: "英", tagline: "词汇语法 / 阅读 / 翻译 / 写作" },
    "public-combined": { label: "文化合卷", color: "#6366f1", icon: "文", tagline: "数学 + 英语 · 两科连考" },
    "ee-special": { label: "电工专项", color: "#F97316", icon: "电", tagline: "单选 / 判断 / 填空 / 应用" },
    "c-special": { label: "C 语言专项", color: "#10B981", icon: "C", tagline: "单选 / 判断 / 填空 / 应用" },
    "net-special": { label: "计网专项", color: "#06B6D4", icon: "网", tagline: "单选 / 判断 / 填空 / 应用" },
    "major-combined": { label: "专业综合合卷", color: "#F97316", icon: "专", tagline: "电工 + C + 计网 · 三科合卷" },
    "full-combined": { label: "全真模拟卷", color: "#7c3aed", icon: "全", tagline: "数学 + 英语 + 专业 · 三科连考" }
  };
  const EXAM_GROUPS = [
    { title: "公共基础课", ids: ["math-full", "english-full", "public-combined"] },
    { title: "专业基础课", ids: ["ee-special", "c-special", "net-special", "major-combined"] },
    { title: "综合模拟", ids: ["full-combined"] }
  ];

  function viewMock() {
    setTitle("模拟考试", true);
    const plans = D.EXAM_PLANS || {};
    const bestOf = (pid) => {
      const hs = (state.history || []).filter((h) => h.exam && h.exam.planId === pid);
      if (!hs.length) return null;
      return hs.reduce((b, h) => (!b || (h.score || 0) > (b.score || 0)) ? h : b, null);
    };
    const cardHtml = (id) => {
      const meta = EXAM_META[id] || { label: id, color: "var(--primary)", icon: "考", tagline: "" };
      const plan = buildExamPlan(plans, id);
      if (!plan) {
        return `<div class="exam-card exam-card-disabled">
          <span class="exam-ico" style="background:${meta.color}">${meta.icon}</span>
          <span class="exam-main"><span class="exam-t">${esc(meta.label)}</span><span class="exam-s">试卷配置加载中…</span></span>
        </div>`;
      }
      const qn = examPlanAnswerCount(plan);
      const mins = plan.minutes;
      const draft = getExamDraft(id);
      const best = bestOf(id);
      const pills = [
        `<span class="pill">${mins ? "限时 " + mins + " 分钟" : "不限时"}</span>`,
        `<span class="pill">交卷出分</span>`,
        `<span class="pill">可对答案</span>`
      ].join("");
      const bestHtml = best ? `<span class="exam-best">🏆 最佳 ${best.score}/${best.fullScore} 分 · 正确率 ${best.acc}%</span>` : "";
      const draftHtml = draft ? `<span class="exam-draft">● 有未完成考试 · 已答 ${draft.answered}/${draft.total} 题${draft.paused ? " · 已暂停" : ""}</span>` : "";
      const actions = draft
        ? `<div class="exam-btns">
             <button class="btn btn-primary btn-sm" data-act="exam-resume" data-plan="${attr(id)}" type="button">继续考试</button>
             <button class="btn btn-ghost btn-sm" data-act="exam-start" data-plan="${attr(id)}" type="button">重新开始</button>
           </div>`
        : `<div class="exam-btns">
             <button class="btn btn-primary btn-sm" data-act="exam-start" data-plan="${attr(id)}" type="button">开始</button>
             ${best ? `<button class="btn btn-ghost btn-sm" data-act="exam-history" data-plan="${attr(id)}" type="button">历史</button>` : ""}
           </div>`;
      return `<div class="exam-card exam-card-v2">
        <span class="exam-ico" style="background:${meta.color}">${meta.icon}</span>
        <span class="exam-main">
          <span class="exam-t">${esc(meta.label)}</span>
          <span class="exam-s">${esc(meta.tagline || "")} · ${qn} 题 · ${mins ? mins + " 分钟" : "不限时"} · ${plan.totalScore} 分</span>
          <span class="exam-meta">${pills}</span>
          ${draftHtml}${bestHtml}
        </span>
        ${actions}
      </div>`;
    };
    const groupsHtml = EXAM_GROUPS.map((g) => `
      <div class="exam-group-title">${g.title}</div>
      <div class="exam-stack">${g.ids.map(cardHtml).join("")}</div>
    `).join("");
    return `
      <div class="section-title">选择试卷</div>
      ${groupsHtml}
      <div class="disclaimer">模拟卷按考纲结构自动组卷，交卷后可查看得分与解析；各卷统一按标准时长限时作答。</div>
    `;
  }

  // #44 考前确认页：卷结构 + 题量分值 + 统一标准时长 + 草稿继续（V5.2.4 起不再分紧凑/不限时档）
  function viewExamStart(planId) {
    setTitle("考前确认", true);
    const plans = D.EXAM_PLANS || {};
    const plan = buildExamPlan(plans, planId);
    if (!plan) {
      return `<div class="empty">试卷配置加载中，请稍后再试<div><button class="btn btn-primary" data-nav="mock" type="button">返回模拟考</button></div></div>`;
    }
    const qn = examPlanAnswerCount(plan);
    const draft = getExamDraft(planId);
    const meta = EXAM_META[planId] || { color: "var(--primary)", icon: "考" };
    // 分段作答小题数：阅读题组按 subN 展开；专业三科为题库均分方案，标注「均分」
    const secAnswerN = (sec) => {
      if (Array.isArray(sec.mix)) {
        return sec.mix.reduce((a, m) => a + ((m.type === "reading" && m.subN) ? (m.n || 0) * m.subN : (m.n || 0)), 0);
      }
      return (sec.type === "reading" && sec.subN) ? (sec.n || 0) * sec.subN : (sec.n || 0);
    };
    const secHtml = (plan.sections || []).map((sec) => {
      const splitTag = ["ee", "c", "net"].includes(sec.key) ? " · 三科均分" : "";
      if (Array.isArray(sec.mix)) {
        const n = secAnswerN(sec);
        const score = sec.mix.reduce((a, m) => a + (m.n || 0) * (m.each || 0), 0);
        return `<div class="exam-start-sec"><span class="exam-start-sec-label">${esc(sec.label)}</span><span class="muted">${n} 题 · 约 ${Math.round(score)} 分${splitTag}</span></div>`;
      }
      return `<div class="exam-start-sec"><span class="exam-start-sec-label">${esc(sec.label)}</span><span class="muted">${secAnswerN(sec)} 题 · ${sec.target || (sec.n * (sec.each || 0))} 分</span></div>`;
    }).join("");
    return `
      <div class="card exam-start-card">
        <div class="exam-start-head">
          <span class="exam-ico" style="background:${meta.color}">${meta.icon}</span>
          <div style="min-width:0">
            <div class="exam-t" style="font-size:19px">${esc(plan.title)}</div>
            <div class="muted" style="font-size:12px;margin-top:2px">共 ${qn} 题 · ${plan.totalScore} 分 · 限时 ${plan.minutes ? plan.minutes + " 分钟" : "不限时"}</div>
          </div>
        </div>
        <div class="exam-start-note muted">${esc(plan.note || "")}</div>
        <div class="exam-start-secs">${secHtml}</div>
        ${vocabPolicyStatusHtml(planId)}
      </div>
      ${draft ? `<div class="card exam-draft-card">
        <div>● 该卷有未完成考试（已答 ${draft.answered}/${draft.total} 题${draft.paused ? " · 已暂停" : ""}）</div>
        <div style="display:flex;gap:8px;margin-top:10px">
          <button class="btn btn-primary" data-act="exam-resume" data-plan="${attr(planId)}" type="button" style="flex:1">继续考试</button>
          <button class="btn btn-ghost" data-act="exam" data-plan="${attr(planId)}" type="button" style="flex:1">放弃并重新开始</button>
        </div>
      </div>` : ""}
      <div style="display:flex;gap:10px;margin-top:14px">
        <button class="btn btn-ghost" data-nav="mock" type="button" style="flex:1">返回列表</button>
        <button class="btn btn-primary" data-act="exam" data-plan="${attr(planId)}" type="button" style="flex:2;height:48px;font-size:15px;font-weight:700">开始考试</button>
      </div>
    `;
  }

  /* ========== 数据分析看板 ========== */
  function viewStats() {
    setTitle("数据分析", true);
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000);
      days.push({ key: localDayKey(d), label: (d.getMonth() + 1) + "/" + d.getDate(), date: localDayKey(d) });
    }
    const dayStat = days.map((d) => {
      const at = state.attempts.filter((a) => localDayKey(new Date(a.at || 0)) === d.date);
      const ok = at.filter((a) => a.correct).length;
      return { ...d, n: at.length, ok, acc: at.length ? Math.round((ok / at.length) * 100) : 0 };
    });
    const maxN = Math.max(1, ...dayStat.map((x) => x.n));

    const subjNames = ["高等数学", "英语", "电工电子技术基础", "C语言程序设计", "计算机网络基础"];
    const subjRows = subjNames.map((n) => {
      const p = subjStat(n);
      return { name: n, short: subjOf(n).short, color: subjOf(n).color, ...p };
    });
    const maxDone = Math.max(1, ...subjRows.map((r) => r.done));

    const weak = weakPoints(8).filter((w) => w.t > 0);
    const totalDone = new Set(state.attempts.map((a) => a.questionId).filter(Boolean)).size;
    const totalOk = state.attempts.filter((a) => a.correct).length;
    const totalAcc = state.attempts.length ? Math.round((totalOk / state.attempts.length) * 100) : 0;

    return `
      <div class="stat-grid" style="margin-bottom:16px">
        <div class="stat-box"><div class="n">${totalDone}</div><div class="l">已练题数</div></div>
        <div class="stat-box"><div class="n">${totalAcc}%</div><div class="l">总正确率</div></div>
        <div class="stat-box"><div class="n">${state.attempts.length}</div><div class="l">作答次数</div></div>
        <div class="stat-box"><div class="n">${Object.keys(state.wrong).length}</div><div class="l">错题数</div></div>
      </div>

      <div class="section-title">近 7 日学习量</div>
      <div class="card">
        ${dayStat.every((d) => !d.n) ? `
        <div style="display:flex;align-items:center;gap:12px">
          <div style="width:40px;height:40px;border-radius:12px;background:var(--primary-soft);display:grid;place-items:center;font-size:19px;flex-shrink:0">📈</div>
          <div style="flex:1;min-width:0">
            <div style="font-size:14px;font-weight:600;color:var(--text)">还没有学习记录</div>
            <div class="muted" style="font-size:12px;line-height:1.5">做完今日 30 题就会出趋势</div>
          </div>
          <button class="btn btn-primary btn-sm" data-act="daily" type="button">去做题</button>
        </div>` : `
        <div style="display:flex;align-items:flex-end;gap:8px;height:120px;padding:8px 0">
          ${dayStat.map((d) => `
            <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end">
              <span class="muted" style="font-size:11px">${d.n}</span>
              <div style="width:100%;max-width:36px;height:${Math.max(4, Math.round((d.n / maxN) * 80))}px;background:var(--primary);border-radius:4px 4px 0 0;opacity:${d.n ? 1 : 0.25}"></div>
              <span class="muted" style="font-size:11px">${d.label}</span>
            </div>
          `).join("")}
        </div>`}
      </div>

      <div class="section-title">正确率趋势（近 7 日）</div>
      <div class="card">
        ${dayStat.every((d) => !d.n) ? `<div class="muted" style="text-align:center;font-size:13px;padding:6px 0">做几道题后，这里会显示每天的答对率</div>` : `
        <svg viewBox="0 0 280 100" width="100%" height="120" role="img" aria-label="正确率趋势">
          <polyline fill="none" stroke="var(--primary)" stroke-width="2"
            points="${dayStat.map((d, i) => (20 + i * 40) + "," + (90 - (d.acc / 100) * 70)).join(" ")}" />
          ${dayStat.map((d, i) => `
            <circle cx="${20 + i * 40}" cy="${90 - (d.acc / 100) * 70}" r="3.5" fill="var(--primary)" />
            <text x="${20 + i * 40}" y="100" text-anchor="middle" font-size="9" fill="currentColor" opacity="0.6">${d.label}</text>
            <text x="${20 + i * 40}" y="${84 - (d.acc / 100) * 70}" text-anchor="middle" font-size="9" fill="currentColor" opacity="0.75">${d.n ? d.acc + "%" : "—"}</text>
          `).join("")}
        </svg>`}
      </div>

      <div class="section-title">科目进度</div>
      <div class="card">
        ${subjRows.map((r) => `
          <div class="hbar-block">
            <div class="hbar-row">
              <div class="label">${esc(r.short)}</div>
              <div class="hbar-track"><div class="hbar-fill" style="width:${r.total ? Math.round((r.done / r.total) * 100) : 0}%;background:${r.color}"></div></div>
              <div class="val">${r.done}/${r.total}</div>
            </div>
            <div class="hbar-meta">正确率 ${r.acc == null ? "—" : r.acc + "%"} · 覆盖率 ${r.total ? Math.round((r.done / r.total) * 100) : 0}%</div>
          </div>
        `).join("")}
      </div>

      <div class="section-title">题型正确率</div>
      <div class="card">
        ${(function() {
          var types = [["single","单选"],["judge","判断"],["fill","填空"],["calc","计算"],["apply","应用"]];
          var rows = types.map(function(t){
            var arr = state.attempts.filter(function(a){ var q = qById(a.questionId); return q && q.type === t[0]; });
            var ok = arr.filter(function(a){ return a.correct; }).length;
            return { name: t[1], n: arr.length, ok: ok, acc: arr.length ? Math.round(ok/arr.length*100) : null };
          });
          if (!rows.some(function(r){ return r.n > 0; })) return '<div class="empty">暂无题型数据</div>';
          return rows.map(function(r){
            return '<div class="hbar-row">' +
              '<div class="label">' + r.name + '</div>' +
              '<div class="hbar-track"><div class="hbar-fill" style="width:' + (r.acc == null ? 0 : Math.max(3, r.acc)) + '%;background:' + (r.acc == null ? 'var(--border)' : (r.acc >= 70 ? 'var(--success)' : 'var(--warning)')) + '"></div></div>' +
              '<div class="val">' + (r.acc == null ? "暂无数据" : r.acc + "% · " + r.n) + '</div>' +
            '</div>';
          }).join("");
        })()}
      </div>

      <div class="section-title">薄弱知识点 TOP</div>
      ${weak.length ? `<div class="card" style="padding:0">
        ${weak.map((w, i) => `
          <button class="list-row" data-act="prac-point" data-p="${attr(w.point)}" type="button">
            <span class="mono" style="width:22px;opacity:0.55">${i + 1}</span>
            <span class="main">
              <span class="t">${esc(w.point || "未命名")}</span>
              <span class="s">${esc(subjOf(w.subject).short)} · 正确率 ${w.rate == null ? "—" : w.rate + "%"} · 已练 ${w.t}</span>
            </span>
            <span class="end">›</span>
          </button>
        `).join("")}
      </div>` : `<div class="empty">做几道题后这里会显示薄弱考点</div>`}

      <div class="section-title">模拟考历史</div>
      ${(state.history || []).length ? `<div class="card" style="padding:0">
        ${(state.history || []).slice(0, 5).map((h) => `
          <button class="list-row" data-act="exam-open" data-id="${attr(h.id)}" type="button">
            <span class="main"><span class="t">${esc(h.title || "模拟考")}</span>
            <span class="s">${new Date(h.at || 0).toLocaleDateString("zh-CN")} · ${h.score != null ? h.score + "/" + h.fullScore : ""} · ${h.acc != null ? h.acc + "%" : ""}${h.ids ? " · 可回看" : ""}</span></span>
            <span class="end">›</span>
          </button>
        `).join("")}
      </div>` : `<div class="empty">暂无模拟考记录</div>`}
    `;
  }

  /* ========== 错题本 ========== */
  // 当前错题本/收藏页「可见」的题目 ids：跟随科目/错误次数筛选，导出 TXT 与打印 PDF 共用，
  // 避免「屏幕筛了 C 语言，导出却是全部」的口径不一致。
  function visibleExportIds() {
    if (state.wrongTab === "fav") {
      return Object.keys(state.fav).filter(function (id) { return state.fav[id] && qById(id); });
    }
    var subjFilter = state.wrongSubj || "all";
    var nFilter = state.wrongNFilter || 0;
    return Object.keys(state.wrong)
      .map(function (id) { var q = qById(id); var w = state.wrong[id]; return (q && w && !w.mastered) ? { q: q, w: w } : null; })
      .filter(Boolean)
      .filter(function (it) { return subjFilter === "all" || it.q.subject === subjFilter; })
      .filter(function (it) { return !nFilter || (it.w.n || 1) >= nFilter; })
      .map(function (it) { return it.q.id; });
  }

  // 生成完整打印稿（题干+选项+答案+解析）并触发浏览器打印，打印后自动移除。
  // ids 为题目 id 数组，kindLabel 为标题后缀（如「错题本」「收藏题」「本题」）。
  function doPrintSheet(ids, kindLabel) {
    ids = (ids || []).filter(function (id) { return qById(id); });
    if (!ids.length) { toastLite("暂无内容可打印"); return; }
    var html = '<div class="print-sheet" id="printSheet">' +
      '<h1>gxzsb ' + esc(kindLabel) + ' · 共 ' + ids.length + ' 题</h1>' +
      '<p class="p-meta">导出日期 ' + new Date().toLocaleDateString() + ' · 含题干 / 选项 / 答案 / 解析</p>';
    ids.forEach(function (id, i) {
      var q = qById(id); if (!q) return;
      html += '<div class="p-item">';
      html += '<div class="p-stem"><b>' + (i + 1) + '.</b> ' + mathHtml(String(q.stem || "")) + '</div>';
      if (q.options && q.options.length) {
        html += '<div class="p-opts">';
        q.options.forEach(function (o, idx) {
          var letter = "ABCD"[idx] || ("#" + (idx + 1));
          var isCorrect = String(o) === String(q.answer);
          html += '<div class="p-opt' + (isCorrect ? " p-correct" : "") + '">' + letter + '. ' + mathHtml(String(o)) + (isCorrect ? '  ✓' : '') + '</div>';
        });
        html += '</div>';
      }
      html += '<div class="p-ans"><b>答案：</b>' + esc(String(Array.isArray(q.answer) ? q.answer.join(" / ") : (q.answer || ""))) + '</div>';
      var exp = ensureExplain(q) || q.analysis || "";
      var expPrint = String(exp)
        .replace(/<[^>]+>/g, "")
        .replace(/frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)")
        .replace(/\n/g, "<br>");
      html += '<div class="p-exp"><b>解析：</b>' + expPrint + '</div>';
      html += '</div>';
    });
    html += '</div>';
    var oldSheet = document.getElementById("printSheet"); if (oldSheet) oldSheet.remove();
    document.body.insertAdjacentHTML("beforeend", html);

    // 打印稿刚插入时移动端布局提交比桌面慢：先强制一次 reflow，再等两帧 + 200ms 才 print，
    // 否则 window.print() 可能拿到「已生成但未排版」的快照，表现为预览有内容、导出 PDF 空白。
    var sheet = document.getElementById("printSheet");
    if (sheet) { void sheet.offsetHeight; }

    // 字号缩放（applyFontSize 写在 html 上的 zoom）会被带进打印，
    // 缩放到页面之外就整页空白，打印期间临时归 1，打印结束再还原。
    var prevZoom = document.documentElement.style.zoom;
    document.documentElement.style.zoom = "1";

    function restoreZoom() {
      document.documentElement.style.zoom = prevZoom;
      window.onafterprint = null;
    }
    function removeSheet() {
      var p = document.getElementById("printSheet"); if (p) p.remove();
    }
    window.onafterprint = function () { restoreZoom(); removeSheet(); };
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        setTimeout(function () {
          window.print();
          // print 返回即还原字号（若浏览器没触发 onafterprint，字号也不会长期失效）；
          // 打印稿延后移除，避免某端 print 异步取内容时被提前撤掉。屏幕上它本就是 display:none。
          restoreZoom();
          setTimeout(removeSheet, 1500);
        }, 200);
      });
    });
  }

  function viewWrong() {
    setTitle("错题 / 收藏", false);
    const now = Date.now();
    const tab = state.wrongTab || "wrong";
    const allItems = Object.keys(state.wrong)
      .map(function (id) {
        const q = qById(id);
        const w = state.wrong[id];
        return q ? { q: q, w: w, due: (w.due || 0) <= now && !w.mastered } : null;
      })
      .filter(Boolean)
      .sort(function (x, y) {
        return x.due === y.due ? (x.w.last || 0) - (y.w.last || 0) : x.due ? -1 : 1;
      });
    // 拆成「待复习」和「已掌握」两组
    const items = allItems.filter(function (it) { return !it.w.mastered; });
    const masteredItems = allItems.filter(function (it) { return it.w.mastered; });
    const due = items.filter(function (x) { return x.due; }).length;
    const favs = Object.keys(state.fav)
      .filter(function (id) { return state.fav[id]; })
      .map(function (id) { return qById(id); })
      .filter(Boolean);

    // 按科目统计错题（只统计待复习）
    const subjStats = {};
    items.forEach(function (it) {
      const s = it.q.subject;
      subjStats[s] = (subjStats[s] || 0) + 1;
    });
    const subjFilter = state.wrongSubj || "all";
    const nFilter = state.wrongNFilter || 0; // 0=全部, 2=错≥2, 3=错≥3, 5=错≥5
    let filteredItems = items;
    if (subjFilter !== "all") filteredItems = filteredItems.filter(function (it) { return it.q.subject === subjFilter; });
    if (nFilter) filteredItems = filteredItems.filter(function (it) { return (it.w.n || 1) >= nFilter; });
    // 分页渲染，避免错题很多时一次插入过大 DOM
    const pageSize = state.wrongPageSize || 40;
    const pageNo = state.wrongPage || 1;
    const pageItems = filteredItems.slice(0, pageNo * pageSize);
    const moreWrong = filteredItems.length > pageItems.length;

    function rows(arr, kind) {
      if (!arr.length) {
        const msg = kind === "fav" ? "还没有收藏题。做题时点「收藏」。" : "暂无错题，继续保持！";
        return (
          '<div class="empty-state">' +
          '<div class="es-icon">🎉</div>' +
          '<div class="es-title">' + esc(msg) + '</div>' +
          '<div class="es-desc">多刷题、多复盘，错题会越来越少的</div>' +
          '<div class="es-action" style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">' +
          '<button class="btn btn-primary btn-sm" data-act="daily" type="button">去做今日 30 题</button>' +
          '<button class="btn btn-ghost btn-sm" data-nav="bank" type="button">去题库</button>' +
          "</div></div>"
        );
      }
      return (
        '<div class="card" style="padding:0">' +
        arr
          .map(function (it) {
            const q = kind === "wrong" ? it.q : it;
            const w = kind === "wrong" ? it.w : null;
            const isDue = kind === "wrong" && it.due;
            if (kind === "wrong") {
              const reasonLabel = { concept: "概念不清", calc: "计算失误", read: "审题偏差", formula: "公式记错" }[w && w.reason] || "";
              const isMastered = !!(w && w.mastered);
              // 右侧两个按钮：✓ 标记掌握 / ↩ 恢复
              const actionBtn = isMastered
                ? '<button data-act="unmaster-wrong" data-id="' + attr(q.id) + '" title="恢复到待复习" type="button" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;color:var(--success);font-size:18px;padding:8px;cursor:pointer">↩</button>'
                : '<button data-act="master-wrong" data-id="' + attr(q.id) + '" title="标记已掌握" type="button" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;color:var(--success);font-size:18px;padding:8px;cursor:pointer">✓</button>';
              return (
                '<div class="list-row" style="display:flex;align-items:center;gap:4px;position:relative' + (isMastered ? ';opacity:.55' : '') + '">' +
                '<button data-act="open-q" data-id="' + attr(q.id) + '" type="button" style="flex:1;text-align:left;background:none;border:none;display:flex;align-items:center;gap:10px;padding:12px 16px;padding-right:56px">' +
                '<span class="dot" style="background:' + (subjOf(q.subject).color || "#2563EB") + ';flex-shrink:0"></span>' +
                '<span class="main" style="flex:1;min-width:0"><span class="t" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + mathHtml(String(q.stem).slice(0, 50)) + '</span>' +
                '<span class="s" style="display:block;font-size:12px;color:#888;margin-top:2px">' + esc(q.typeLabel || "题") + " · " + esc(q.subject) + " · 错" + (w ? w.n : 1) + "次" + (reasonLabel ? " · " + reasonLabel : "") + (isMastered ? " · 已掌握" : (isDue ? " · 到期" : "")) + '</span></span>' +
                '</button>' +
                actionBtn +
                '</div>'
              );
            }
            return (
              '<button class="list-row" data-act="open-q" data-id="' + attr(q.id) + '" type="button">' +
              '<span class="dot" style="background:' + (subjOf(q.subject).color || "#2563EB") + '"></span>' +
              '<span class="main"><span class="t">' + esc(String(q.stem).slice(0, 36)) + '</span>' +
              '<span class="s">' + esc(q.typeLabel || "题") + " · " + esc(q.subject) + ' · ★收藏</span></span><span class="end">›</span></button>'
            );
          })
          .join("") +
        "</div>"
      );
    }

    let body = "";
    if (tab === "wrong") {
      let subjChips = '<button class="chip ' + (subjFilter === "all" ? "is-active" : "") + '" data-act="wrong-subj" data-v="all" type="button">全部 ' + items.length + '</button>';
      Object.keys(subjStats).forEach(function (s) {
        subjChips += '<button class="chip ' + (subjFilter === s ? "is-active" : "") + '" data-act="wrong-subj" data-v="' + attr(s) + '" type="button">' + esc(subjOf(s).short) + ' ' + subjStats[s] + '</button>';
      });
      // 错误次数筛选
      const nOpts = [[0, "全部次数"], [2, "错≥2"], [3, "错≥3"], [5, "错≥5"]];
      let nChips = nOpts.map(function (o) {
        return '<button class="chip ' + (nFilter === o[0] ? "is-active" : "") + '" data-act="wrong-nfilter" data-v="' + o[0] + '" type="button">' + o[1] + '</button>';
      }).join("");

      // 已掌握折叠区
      let masteredSection = "";
      if (masteredItems.length) {
        const expanded = !!state.wrongMasteredOpen;
        masteredSection =
          '<div class="section-title" style="margin-top:16px">' +
          '<button class="btn btn-ghost btn-sm" data-act="wrong-mastered-toggle" type="button" style="padding:4px 10px;font-size:12px">' +
          (expanded ? "▾ 已掌握（" + masteredItems.length + "）· 点击收起" : "▸ 已掌握（" + masteredItems.length + "）· 点击展开") +
          "</button></div>" +
          (expanded ? rows(masteredItems, "wrong") : "");
      }

      body =
        (allItems.length === 0
          ? '<div class="card" style="text-align:center;padding:28px 20px">' +
            '<div style="width:64px;height:64px;border-radius:20px;background:var(--primary-soft);display:grid;place-items:center;margin:0 auto 14px">' +
            '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="color:var(--primary)"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/></svg>' +
            '</div>' +
            '<div style="font-size:16px;font-weight:700">错题本还是空的</div>' +
            '<p class="muted" style="font-size:13px;line-height:1.65;margin:8px auto 18px;max-width:280px">做错的题会自动收进这里，并按遗忘曲线在到期日提醒重做。</p>' +
            '<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">' +
            '<button class="btn btn-primary" data-act="daily" type="button">去做今日 30 题</button>' +
            '<button class="btn btn-ghost" data-nav="bank" type="button">去题库</button>' +
            '</div></div>'
          : '<div class="card"><strong>今天有 ' + due + " 道题该重做</strong>" +
        '<p class="muted" style="font-size:13px;margin:6px 0 12px;line-height:1.6">按艾宾浩斯遗忘曲线自动排期，到期重做记得更牢；点 ✓ 手动标记已掌握</p>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button class="btn btn-primary" data-act="due" type="button"' + (due ? "" : " disabled") + ">开始重做到期题</button>" +
        '<button class="btn btn-ghost" data-act="practice-wrong-all" type="button"' + (items.length ? "" : " disabled") + ">刷全部待复习错题</button>" +
        "</div></div>" +
        '<div class="stat-grid" style="margin:16px 0">' +
        '<div class="stat-box"><div class="n">' + items.length + '</div><div class="l">待复习</div></div>' +
        '<div class="stat-box"><div class="n">' + masteredItems.length + '</div><div class="l">已掌握</div></div>' +
        '<div class="stat-box"><div class="n">' + due + '</div><div class="l">今日到期</div></div>' +
        '<div class="stat-box"><div class="n">' + allItems.length + '</div><div class="l">总错题</div></div>' +
        "</div>" +
        '<div class="section-title">按科目筛选</div>' +
        '<div class="chip-row" style="margin-bottom:12px;flex-wrap:wrap">' + subjChips + "</div>" +
        '<button class="btn btn-ghost btn-sm" data-act="wrong-adv-toggle" type="button" style="margin-bottom:12px;width:100%">' +
        (state.wrongAdvOpen ? "▾ 收起高级筛选" : "▸ 高级筛选（遗忘曲线 / 错误次数 / 错因）") +
        "</button>" +
        (state.wrongAdvOpen ? (
          '<div class="filter-drawer">' +
          '<div class="fd-title">遗忘曲线节奏</div>' +
          '<div class="chip-row" style="margin-bottom:12px;flex-wrap:wrap">' +
          ["fast","mid","slow"].map(function(k){
            var c = FORGET_CURVES[k];
            return '<button class="chip' + (state.forgetCurve === k ? " is-active" : "") + '" data-act="curve" data-v="' + k + '" type="button">' + c.label + ' (' + c.wrong.slice(1).join("/") + 'd)</button>';
          }).join("") +
          "</div>" +
          '<div class="fd-title">按错误次数筛选</div>' +
          '<div class="chip-row" style="margin-bottom:12px;flex-wrap:wrap">' + nChips + "</div>" +
          '<div class="fd-title">按错因补练</div>' +
          '<div class="chip-row" style="flex-wrap:wrap">' +
          '<button class="chip" data-act="by-reason" data-r="concept" type="button">概念不清</button>' +
          '<button class="chip" data-act="by-reason" data-r="calc" type="button">计算失误</button>' +
          '<button class="chip" data-act="by-reason" data-r="read" type="button">审题偏差</button>' +
          '<button class="chip" data-act="by-reason" data-r="formula" type="button">公式记错</button>' +
          "</div></div>"
        ) : "") +
        '<div class="section-title">错题列表（点题看解析，✓ 标记掌握）</div>' + rows(pageItems, "wrong") +
        (moreWrong ? '<div style="margin:12px 0"><button class="btn btn-ghost btn-block" data-act="wrong-more" type="button">加载更多（' + filteredItems.length + ' 中已显示 ' + pageItems.length + '）</button></div>' : "") +
        masteredSection +
        (allItems.length ? '<div style="margin:12px 0;display:flex;gap:8px">' +
          '<button class="btn btn-ghost btn-sm" data-act="export-txt" type="button" style="flex:1">导出 TXT</button>' +
          '<button class="btn btn-ghost btn-sm" data-act="export-print" type="button" style="flex:1">打印 / PDF</button>' +
        '</div>' : "") +
        (allItems.length ? '<div style="margin:12px 0"><button class="btn btn-ghost btn-block" data-act="clear-wrong" type="button" style="color:var(--error)">' +
          ((subjFilter !== "all" || nFilter) ? ("清空当前筛选的 " + filteredItems.length + " 道错题") : "清空错题本（全部 " + allItems.length + " 道）") +
          '</button></div>' : ""));
    } else if (tab === "fav") {
      body =
        '<div class="section-title">我的收藏</div>' +
        '<p class="muted" style="font-size:12px;margin:0 0 12px">做题时点「收藏」，可反复练典型题。</p>' +
        '<button class="btn btn-primary btn-block" data-act="practice-fav" type="button"' + (favs.length ? "" : " disabled") + ">练习收藏题</button>" +
        '<div style="height:12px"></div>' + rows(favs, "fav");
    }

    return (
      '<div class="seg-top">' +
      '<button class="seg-top-btn ' + (tab === "wrong" ? "is-active" : "") + '" data-act="wrong-tab" data-v="wrong" type="button">错题 ' + items.length + "</button>" +
      '<button class="seg-top-btn ' + (tab === "fav" ? "is-active" : "") + '" data-act="wrong-tab" data-v="fav" type="button">收藏 ' + favs.length + "</button>" +
      "</div>" +
      body
    );
  }

  
function ensureExplain(q) {
  // 原始深度解析存在即优先返回（不再用长度阈值丢弃短解析，也避免模板覆盖题库数据）
  if (q.analysis && String(q.analysis).trim().length) return q.analysis;
  const stem = String(q.stem||"").replace(/frac\{([^}]+)\}\{([^}]+)\}/g,"($1)/($2)");
  const ans = Array.isArray(q.answer)? q.answer.join(" / ") : q.answer;
  const kp = q.knowledgePoint||"";
  const subj = q.subject||"";
  const pit = (q.pitfalls&&q.pitfalls[0])||"注意审题";
  const steps = [
    "① 题目：" + stem.slice(0,50),
    "② 定位考点：" + kp + "。",
    "③ 用对应公式/规则逐步推导（见公式页）。",
    "④ 得出：" + ans + "。",
  ];
  if (subj==="高等数学" && /sin|lim/.test(stem)) steps[2]="③ 用等价无穷小：sin(ax)≈ax；约分得结果。";
  if (subj==="高等数学" && /∫|积分/.test(stem+kp)) steps[2]="③ 凑微分或分部积分，写出原函数。";
  if (subj==="高等数学" && /导|′/.test(stem+kp)) steps[2]="③ 乘积/商/链式法则求导。";
  if (subj==="电工电子技术基础") steps[2]="③ 代入欧姆/运放/KCL 公式计算，注意单位。";
  if (subj==="C语言程序设计") steps[2]="③ 逐步跟踪变量与循环边界。";
  if (subj==="计算机网络基础") steps[2]="③ 按掩码/端口/层次规则判断。";
  if (subj==="英语") steps[2]="③ 按时态/语态/搭配规则排除。";
  let why = "";
  if ((q.type==="single"||q.type==="judge") && q.options) {
    const others = q.options.filter(function(o){ return String(o)!==String(ans); }).slice(0,3);
    why = "\n【其他选项】\n" + others.map(function(o,i){ return "• "+["A","B","C","D"][i]+"「"+String(o).slice(0,24)+"」：与答案不符，注意"+(subj==="英语"?"时态/搭配":"公式或符号")+"。"; }).join("\n");
  }
  q.analysis = "【结论】"+ans+"\n【考点】"+kp+"\n【步骤】\n"+steps.join("\n")+why+"\n【易错】"+pit;
  return q.analysis;
}

  // 学习一刻列表渲染：切章节时只更新 #learnList，不重建导航条
  function buildLearnListHTML(cur) {
    const book = (window.STUDY_DATA && window.STUDY_DATA.LEARN_BOOK) || {};
    const chapters = book[cur] || [];
    const sc = subjOf(cur);
    const selCh = (state.learnChapterSel == null || state.learnChapterSel < 0) ? -1 : state.learnChapterSel;
    const showCh = selCh < 0 ? chapters : [chapters[selCh]].filter(Boolean);
    return showCh.map(function (ch, ci) {
      const realCi = selCh < 0 ? ci : selCh;
      return (
        '<div class="formula-group">' +
        '<div class="formula-group-title"><span class="line" style="background:' + (sc.color || "#2563EB") + '"></span>' +
        esc(ch.chapter) + '<span class="muted">（' + (ch.points || []).length + "）</span></div>" +
        (function () {
          if (!ch.outline) return "";
          var segs = String(ch.outline).split(/；|;/).map(function (s) { return s.trim(); }).filter(Boolean);
          if (segs.length > 1) {
            return '<ul class="syl-list" style="margin:0 0 10px">' + segs.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") + "</ul>";
          }
          return '<p class="chapter-outline">' + esc(ch.outline) + "</p>";
        })() +
        '<div class="card" style="padding:0;overflow:hidden">' +
        (ch.points || []).map(function (p, pi) {
          return (
            '<button class="kp-card" data-act="learn-open" data-id="' + attr(p.id) + '" type="button">' +
            '<span class="num" style="width:32px;height:32px;border-radius:10px;display:grid;place-items:center;font-weight:800;flex-shrink:0;background:' +
            (sc.color || "#2563EB") + ';color:#fff">' + (realCi + 1) + "." + (pi + 1) + "</span>" +
            '<span style="flex:1;min-width:0"><span class="t" style="display:block;font-weight:700;font-size:15px">' + esc(p.name) + "</span>" +
            '<span class="s" style="font-size:12px;color:var(--text-sub);display:block;margin-top:2px">' + esc(p.outline || "") + "</span>" +
            '<span style="font-size:11px;color:var(--text-sub);display:block;margin-top:4px">' + esc(p.level || "") + " · " + (p.minutes || 6) + " 分钟 · " + esc(p.relatedFormula || "") + "</span></span>" +
            '<span class="kp-badge ' + (p.level === "冲刺" ? "hard" : p.level === "强化" ? "mid" : "") + '">' + esc(p.level || "") + "</span>" +
            "</button>"
          );
        }).join("") +
        "</div></div>"
      );
    }).join("");
  }

  function viewLearn() {
    setTitle("学习一刻", true);
    const book = (window.STUDY_DATA && window.STUDY_DATA.LEARN_BOOK) || {};
    const subjects = Object.keys(book);
    const cur = state.learnSubj && book[state.learnSubj] ? state.learnSubj : subjects[0];
    if (state.learnSubj !== cur) state.learnSubj = cur;
    const chapters = book[cur] || [];
    const sc = subjOf(cur);
    const selCh = (state.learnChapterSel == null || state.learnChapterSel < 0) ? -1 : state.learnChapterSel;
    const total = chapters.reduce(function (n, ch) { return n + (ch.points || []).length; }, 0);
    return (
      '<div class="learn-hero"><h2>学习一刻</h2><p>严格按 2027 考纲精讲：高数走步骤，英语讲规则，电工讲定律，C 讲执行，计网讲过程。学完直接去练。</p></div>' +
      '<div class="chip-row" style="margin-bottom:16px">' +
      subjects.map(function (t) {
        return '<button class="chip ' + (t === cur ? "is-active" : "") + '" data-act="learn-subj" data-v="' + attr(t) + '" type="button">' + esc(subjOf(t).short || t) + "</button>";
      }).join("") +
      "</div>" +
      '<div class="subject-banner ' + (sc.cls || "") + '"><span class="swatch"></span><strong>' + esc(cur) + '</strong><span class="muted">' + chapters.length + " 个大纲小节 · " + total + " 个知识点</span></div>" +
      '<div class="fnav-row">' +
        '<button class="chip fnav-chip ' + (selCh < 0 ? "is-active" : "") + '" data-act="learn-chapter" data-ci="-1" type="button">全部</button>' +
        chapters.map(function (ch, ci) {
          return '<button class="chip fnav-chip ' + (ci === selCh ? "is-active" : "") + '" data-act="learn-chapter" data-ci="' + ci + '" type="button">' + esc(ch.chapter.length > 10 ? ch.chapter.slice(0, 10) + "…" : ch.chapter) + ' <span class="muted">' + (ch.points || []).length + "</span></button>";
        }).join("") +
      "</div>" +
      '<div id="learnList">' + buildLearnListHTML(cur) + "</div>" +
      '<p class="muted" style="font-size:12px;margin-top:16px;text-align:center">共 ' + total + " 个知识点 · 按 2027 广西专升本考纲编写</p>"
    );
  }

  function viewLearnDetail(id) {
    const book = (window.STUDY_DATA && window.STUDY_DATA.LEARN_BOOK) || {};
    let allPoints = [];
    Object.keys(book).forEach(function (subj) {
      (book[subj] || []).forEach(function (ch) {
        (ch.points || []).forEach(function (p) {
          allPoints.push({ p: p, subj: subj, chapter: ch.chapter });
        });
      });
    });
    let idx = allPoints.findIndex(function (x) { return x.p.id === id; });
    let pt = idx >= 0 ? allPoints[idx] : null;
    if (!pt) return '<div class="card"><div class="empty">未找到知识点</div></div>';
    const nextPt = idx < allPoints.length - 1 ? allPoints[idx + 1] : null;
    const p = pt.p;
    setTitle(p.name, true);
    const sc = subjOf(pt.subj);
    const isEnLang = pt.subj === "英语";
    const ft = function (s) {
      return isEnLang ? escKeep(String(s == null ? "" : s)) : mathHtml(s);
    };
    return (
      '<div class="card">' +
      '<div class="row-between"><strong style="font-size:17px">' + esc(p.name) +
      '</strong><span class="chip">' + esc(p.level) + " · " + (p.minutes || 6) + " 分钟</span></div>" +
      '<p class="muted" style="margin-top:8px">' + esc(pt.subj) + " · " + esc(pt.chapter) + "</p>" +
      (p.outline
        ? '<div class="f-row" style="margin-top:10px"><span class="f-tag">考纲</span><span class="f-txt">' + esc(p.outline) + "</span></div>"
        : "") +
      "</div>" +
      '<div class="f-card" style="border-left:3px solid ' + (sc.color || "#2563EB") + '">' +
      '<div class="f-head"><span class="f-name">' + esc(p.name) + "</span>" +
      '<span class="chip chip-soft" style="background:' + (sc.color || "#2563EB") + '18;color:' + (sc.color || "#2563EB") + ';border:0">' + esc(sc.short || pt.subj) + "</span></div>" +
      (p.plain ? '<div class="f-row"><span class="f-tag plain">说人话</span><span class="f-txt">' + ft(p.plain) + "</span></div>" : "") +
      (p.steps && p.steps.length
        ? '<ol class="f-steps">' + p.steps.map(function (st) { return "<li>" + ft(st) + "</li>"; }).join("") + "</ol>"
        : "") +
      (p.example ? '<div class="f-row"><span class="f-tag ex">例题</span><span class="f-txt">' + ft(p.example) + "</span></div>" : "") +
      (p.answer ? '<div class="f-row"><span class="f-tag ok">答案</span><span class="f-txt"><b>' + ft(p.answer) + "</b></span></div>" : "") +
      (p.examTip ? '<div class="f-row"><span class="f-tag tip">应试口诀</span><span class="f-txt">' + ft(p.examTip) + "</span></div>" : "") +
      (p.warn ? '<div class="f-row"><span class="f-tag bad">易错</span><span class="f-txt">' + ft(p.warn) + "</span></div>" : "") +
      (p.relatedFormula
        ? '<div class="f-row"><span class="f-tag">相关公式</span><span class="f-txt">' + esc(p.relatedFormula) + "</span></div>"
        : "") +
      '<div class="f-actions">' +
      '<button class="btn btn-ghost btn-sm" data-act="learn-practice" data-p="' + attr(p.kp || p.name) + '" data-subj="' + attr(pt.subj) + '" type="button">练相关题</button>' +
      '<button class="btn btn-ghost btn-sm" data-act="goto-formula" data-subj="' + attr(pt.subj) + '" type="button">查看公式</button>' +
      "</div></div>" +
      '<div style="display:flex;flex-direction:column;gap:8px;margin:16px 0 8px">' +
      '<button class="btn btn-primary btn-block" data-act="learn-practice" data-p="' + attr(p.kp || p.name) + '" data-subj="' + attr(pt.subj) + '" type="button">去练习该考点</button>' +
      (nextPt ? '<a class="btn btn-ghost btn-block" href="#/learn-point/' + attr(nextPt.p.id) + '" type="button">下一个：' + esc(nextPt.p.name) + '</a>' : '') +
      '<button class="btn btn-ghost btn-block" data-act="learn-mark" data-id="' + attr(p.id) + '" type="button">标记已学</button>' +
      '<button class="btn btn-ghost btn-block" data-act="learn-back-list" type="button">返回知识列表</button>' +
      "</div>"
    );
  }


  /* ================= 公式↔题库关联（只读外层：仅读 Q，复用 startSession；不改题库加载/会话/判分内部） ================= */
  // 别名规则：公式手册主题名 → 题库考点/标签关键词（同科目限定，高置信优先；宁可少关联，不硬塞）
  const FORMULA_LINK_RULES = {
    "高等数学": {
      "重要极限（sin 型）": { stem: ["sin"], bucket: ["重要极限", "极限计算", "极限与连续"] },
      "重要极限（e 型）": { stem: ["1+1", "e^", "e="], bucket: ["重要极限", "极限计算", "极限与连续"] },
      "常用等价无穷小": { kp: ["无穷小", "极限计算", "极限与连续"] },
      "导数基本公式": { kp: ["导数公式", "求导公式", "导数与微分"] },
      "乘积与商法则": { kp: ["导数与微分", "求导公式", "复合函数求导", "导数公式"] },
      "链式法则（复合求导）": { kp: ["复合函数求导", "导数与微分", "求导公式"] },
      "不定积分基本公式": { kp: ["不定积分", "不定积分公式", "原函数"] },
      "牛顿—莱布尼茨公式": { kp: ["定积分", "定积分计算", "定积分性质"] },
      "凑微分（第一换元）": { kp: ["换元积分", "不定积分"] },
      "分部积分": { kp: ["分部积分", "不定积分"] },
      "变上限积分求导": { kp: ["定积分", "导数与微分"] },
      "定积分求面积": { kp: ["定积分应用", "定积分及其应用", "定积分"] },
      "旋转体体积（绕 x 轴）": { kp: ["定积分应用", "定积分及其应用", "定积分"], stem: ["旋转", "体积", "绕"] },
      "点火公式（Wallis公式）": { kp: ["定积分", "定积分计算"], stem: ["wallis", "点火", "sin^n", "cos^n"] },
      "求极值与闭区间最值": { kp: ["极值", "最值", "导数应用"] },
      "隐函数求导": { kp: ["导数与微分", "导数定义"], stem: ["隐函数"] },
      "对数求导法": { kp: ["导数与微分"], stem: ["对数求导"] },
      "夹逼准则与单调有界准则": { kp: ["极限计算", "极限与连续"], stem: ["夹逼", "单调", "有界"] },
      "定积分的奇偶性（对称区间）": { kp: ["定积分性质", "定积分"], stem: ["奇偶", "对称区间"] },
      "洛必达法则": { kp: ["洛必达", "极限计算", "极限与连续"] },
      "常用泰勒（麦克劳林）公式": { kp: ["极限与连续", "导数与微分"], stem: ["泰勒", "麦克劳林", "taylor"] },
      "微分中值定理": { kp: ["导数应用"], stem: ["中值定理", "罗尔", "拉格朗日", "柯西"] },
      "广义积分（无穷限）": { kp: ["定积分"], stem: ["广义积分", "无穷限", "反常积分"] },
      "二阶常系数齐次微分方程": { kp: ["二阶齐次", "微分方程", "常微分方程"] },
      "连续与间断点": { kp: ["极限与连续"], stem: ["间断", "连续"] },
      "凹凸区间与拐点": { kp: ["导数应用"], stem: ["凹凸", "拐点"] },
      "一阶线性微分方程": { kp: ["一阶线性", "微分方程", "常微分方程"] },
      "无穷小的比较": { kp: ["无穷小", "极限与连续"] },
      "有理函数积分（拆分）": { kp: ["不定积分"], stem: ["有理函数", "部分分式", "拆分"] },
      "函数三要素与四大性质": { kp: ["函数定义域", "函数概念", "函数性质", "函数奇偶性"] },
      "反函数与复合分解": { kp: ["函数概念", "复合函数求导"], stem: ["反函数"] },
      "参数方程求导": { kp: ["导数与微分"], stem: ["参数方程"] },
      "高阶导数": { kp: ["导数与微分", "导数公式"] },
      "微分与一阶形式不变性": { kp: ["微分", "导数与微分"] },
      "闭区间连续函数性质": { kp: ["极限与连续"], stem: ["零点", "介值", "最值定理", "闭区间"] },
      "函数作图主要步骤": { kp: ["导数应用"], stem: ["作图", "渐近线", "单调区间"] },
      "可分离变量微分方程": { kp: ["可分离变量", "微分方程", "常微分方程"] },
      "降阶法": { kp: ["微分方程", "常微分方程"], stem: ["降阶"] },
      "二阶线性方程解的结构": { kp: ["二阶齐次", "微分方程", "常微分方程"] },
      "二阶常系数非齐次（了解）": { kp: ["微分方程", "常微分方程"] },
      "曲线的渐近线": { kp: ["导数应用", "极限与连续"], stem: ["渐近线"] },
      "常用根式积分公式": { kp: ["不定积分", "换元积分"], stem: ["根式", "sqrt"] },
      "降幂公式与半角": { stem: ["sin²", "cos²", "sin^2", "cos^2", "降幂", "半角"] }
    },
    "英语": {
      "一般现在时": { stem: ["usually", "often", "always", "everyday", "sometimes", "never", "seldom", "generally", "客观真理"], bucket: ["时态与语态", "时态"] },
      "一般过去时": { stem: ["yesterday", "lastweek", "ago", "justnow", "in2020", "in2021", "usedto"], bucket: ["时态与语态", "时态"] },
      "现在完成时": { kp: ["现在完成时"], stem: ["for", "since", "already", "yet", "ever", "never", "sofar", "recently", "uptillnow"], bucket: ["时态与语态", "时态"] },
      "过去完成时": { stem: ["bythetime", "before", "had", "bylast", "bytheendoflast"], bucket: ["时态与语态", "时态"] },
      "将来时（will / be going to）": { stem: ["tomorrow", "nextweek", "nextmonth", "nextyear", "soon", "will", "goingto", "inthefuture"], bucket: ["时态与语态", "时态"] },
      "过去将来时": { stem: ["would", "wasgoingto", "weregoingto"], bucket: ["时态与语态", "时态"] },
      "现在进行时与过去进行时": { stem: ["now", "look", "listen", "moment", "thistimeyesterday", "wasdoing", "weredoing"], bucket: ["时态与语态", "时态"] },
      "现在完成进行时（常考精简）": { stem: ["beendoing", "havebeen", "hasbeen"], bucket: ["时态与语态", "时态"] },
      "被动语态": { kp: ["被动语态", "语态"], bucket: ["时态与语态"] },
      "定语从句": { kp: ["定语从句"], tag: ["从句"] },
      "名词性从句（主语/宾语/表语从句）": { bucket: ["从句"], tag: ["从句"] },
      "状语从句（时间/条件/让步）": { kp: ["状语从句"], bucket: ["从句"], tag: ["从句"] },
      "不定式 to do": { kp: ["非谓语", "非谓语动词"], tag: ["非谓语"] },
      "动名词 doing": { kp: ["非谓语", "非谓语动词"], tag: ["非谓语"] },
      "被动非谓语（to be done / being done/done）": { kp: ["非谓语", "非谓语动词"], tag: ["非谓语"], stem: ["beingdone", "tobedone", "done"] },
      "虚拟语气（if 条件句）": { stem: ["wouldhave", "couldhave", "shouldhave", "hadi", "werei", "ifihad"], bucket: ["英语语法精编"] },
      "虚拟语气（名词性从句 / 固定句型）": { stem: ["suggest", "demand", "insist", "order", "require", "should"], bucket: ["英语语法精编"] },
      "主谓一致": { kp: ["主谓一致"] },
      "比较级与最高级": { kp: ["形容词比较级", "最高级"] },
      "倒装句（语法拓展）": { stem: ["never", "hardly", "notonly", "onlythen", "so"], bucket: ["英语语法精编"] },
      "强调句（语法拓展）": { stem: ["it is", "it was", "thatwho"], bucket: ["英语语法精编"] },
      "it 的用法": { stem: ["it is", "it was", "it takes", "it seems"], bucket: ["英语语法精编"] },
      "省略与替代": { bucket: ["英语语法精编"] },
      "反意疑问句（语法拓展）": { stem: ["isntit", "doesntit", "dontyou", "willyou", "shallwe", "arentyou"] },
      "冠词 a/an/the/零冠词": { kp: ["冠词"] },
      "代词与物主代词": { kp: ["代词"] },
      "固定搭配（高频介词/动词）": { kp: ["固定搭配", "动词短语", "介词", "词汇与搭配", "词汇辨析"] },
      "英译汉技巧": { kp: ["英译汉"] },
      "汉译英技巧": { kp: ["汉译英"] },
      "写作模板句（图表/观点/书信）": { kp: ["应用文写作", "翻译与写作"] },
      "情态动词": { kp: ["情态动词"] },
      "非谓语作状语（目的/结果/伴随）": { kp: ["非谓语", "非谓语动词"], tag: ["非谓语"] },
      "句子结构（五大基本句型）": { bucket: ["英语语法精编"] }
    },
    "电工电子技术基础": {
      "欧姆定律": { kp: ["欧姆定律"] },
      "电功率": { kp: ["电功率", "功率", "有功功率"] },
      "基尔霍夫电流定律（KCL）": { kp: ["基尔霍夫电流定律"], stem: ["KCL", "节点电流"] },
      "基尔霍夫电压定律（KVL）": { kp: ["基尔霍夫电压定律"], stem: ["KVL", "回路电压"] },
      "串联电阻与分压": { kp: ["串联电阻"], stem: ["串联", "分压"] },
      "并联电阻与分流": { kp: ["并联电阻", "电阻并联"], stem: ["并联", "分流"] },
      "全电路欧姆定律": { kp: ["欧姆定律", "直流电路分析", "电路基本概念"], stem: ["全电路", "电动势", "内阻"] },
      "叠加定理": { kp: ["电路定理", "直流电路分析"], stem: ["叠加"] },
      "戴维南定理": { kp: ["戴维南定理", "电路定理"] },
      "诺顿定理": { kp: ["电路定理", "戴维南定理"], stem: ["诺顿", "norton"] },
      "最大功率传输": { kp: ["电路定理", "功率"], stem: ["最大功率", "负载"] },
      "RC 暂态（电容充放电）": { kp: ["瞬态电路/换路定律", "三要素", "电容特性"], stem: ["RC", "充放电", "电容"] },
      "RL 暂态（电感通断）": { kp: ["瞬态电路/换路定律", "三要素"], stem: ["RL", "电感", "通断"] },
      "正弦交流三要素": { kp: ["周期频率", "有效值", "相位关系"], stem: ["正弦", "三要素", "幅值", "角频率"] },
      "阻抗与相量": { kp: ["感抗容抗", "相位关系", "有效值"], stem: ["阻抗", "相量", "复数"] },
      "有功 / 无功 / 视在功率与功率因数": { kp: ["有功功率", "功率因数", "功率", "有效值"], stem: ["无功", "视在", "功率因数"] },
      "二极管单向导电": { kp: ["二极管", "二极管导通压降", "二极管偏置"], stem: ["单向导电", "正向导通"] },
      "三极管放大与开关": { kp: ["三极管"], stem: ["三极管", "放大", "饱和", "截止"] },
      "电容与电感基本特性": { kp: ["电容特性", "感抗容抗"] },
      "运算放大器（反相放大）": { kp: ["运算放大器", "电压跟随器"], stem: ["反相", "运放"] },
      "运算放大器（同相放大）": { kp: ["运算放大器", "电压跟随器"], stem: ["同相"] },
      "电压比较器": { kp: ["电压比较器", "运算放大器"] },
      "逻辑代数基本公式": { kp: ["逻辑代数", "逻辑代数化简"] },
      "组合逻辑分析与设计": { kp: ["逻辑门", "组合逻辑", "数字电路"], stem: ["组合逻辑", "真值表"] },
      "触发器（基本 RS / JK / D）": { kp: ["数字电路", "逻辑门"], stem: ["触发器", "RS", "JK", "D触发器"] },
      "万用表测电阻/电压/电流": { kp: ["电路基本概念", "电压", "电流方向"], stem: ["万用表"] },
      "理想电压源与电流源": { kp: ["电路基本概念"], stem: ["理想电压源", "理想电流源", "恒压源", "恒流源"] },
      "容抗与感抗": { kp: ["感抗容抗"] },
      "二极管测量": { kp: ["二极管", "二极管导通压降"], stem: ["测量", "万用表"] },
      "二极管简单应用电路": { kp: ["二极管", "半波整流", "发光二极管", "光电二极管"] },
      "线性直流稳压电源": { kp: ["半波整流", "二极管", "稳压"], stem: ["稳压", "整流", "滤波"] },
      "三极管测量与管脚判断": { kp: ["三极管"], stem: ["管脚", "测量", "判断"] },
      "共射放大电路分析": { kp: ["三极管"], stem: ["共射", "放大电路"] },
      "共集放大电路分析": { kp: ["三极管", "电压跟随器"], stem: ["共集", "射极输出"] },
      "运放加法器/减法器/差动放大": { kp: ["运算放大器", "电压跟随器", "电压比较器"], stem: ["加法", "减法", "差动", "差分"] },
      "门电路基础": { kp: ["逻辑门", "数字电路"] },
      "简单时序逻辑分析（除触发器外）": { kp: ["数字电路", "逻辑门"], stem: ["时序", "计数器", "寄存器"] },
      "换路定律": { kp: ["瞬态电路/换路定律", "三要素"], stem: ["换路"] }
    },
    "C语言程序设计": {
      "数据类型与运算": { kp: ["数据类型", "常量"], bucket: ["运算符"] },
      "自增自减": { stem: ["++", "--", "自增", "自减"], bucket: ["运算符"] },
      "逻辑运算与短路": { kp: ["逻辑运算符"], stem: ["&&", "||", "短路"], bucket: ["运算符"] },
      "if / else 配对": { kp: ["if语句", "分支结构"], stem: ["if", "else"] },
      "switch 语句": { kp: ["分支结构", "if语句"], stem: ["switch", "case", "break"] },
      "三种循环": { kp: ["循环与算法", "循环", "for循环", "while循环", "do-while", "嵌套循环"] },
      "常见算法模板：累加 / 最值": { kp: ["常用算法", "循环与算法"], stem: ["累加", "最值", "最大值", "最小值"] },
      "数组与下标": { kp: ["数组", "一维数组"], stem: ["下标", "数组"] },
      "字符串与字符数组": { kp: ["字符串", "数组"], stem: ["字符串", "字符数组", "strlen", "strcpy"] },
      "函数传参（值传递）": { kp: ["函数"], stem: ["传参", "值传递", "形参", "实参"] },
      "指针基础": { kp: ["指针", "指针与数组"], stem: ["指针", "地址", "取地址"] },
      "结构体": { kp: ["结构体"] },
      "递归": { kp: ["函数", "常用算法"], stem: ["递归"] },
      "排序与查找模板": { kp: ["常用算法", "数组"], stem: ["排序", "冒泡", "选择", "查找", "二分"] },
      "交换 / 逆序模板": { kp: ["常用算法", "数组"], stem: ["交换", "逆序", "反转"] },
      "文件读写": { kp: ["文件", "文件操作", "文件指针"] },
      "预处理与宏": { kp: ["预处理"], stem: ["#define", "宏", "预处理"] },
      "变量作用域与存储类别": { kp: ["函数", "数据类型"], stem: ["作用域", "局部变量", "全局变量", "static", "extern"] },
      "动态内存（超纲·选学）": { kp: ["指针", "数据类型"], stem: ["malloc", "free", "动态内存"] },
      "类型转换": { kp: ["数据类型", "运算符"], stem: ["强制转换", "类型转换"] },
      "位运算（超纲·选学）": { kp: ["位运算与表达式"], stem: ["位运算", "按位与", "按位或", "异或", "左移", "右移"], bucket: ["运算符"] },
      "多维数组": { kp: ["二维数组", "数组"] },
      "运算符优先级与结合性": { kp: ["运算符优先级"], stem: ["优先级", "结合性"], bucket: ["运算符"] },
      "常见输入输出格式": { kp: ["输入输出"], stem: ["printf", "scanf", "格式符", "%d", "%f"] },
      "程序结构与编译链接": { kp: ["C程序结构", "编译运行", "main函数"] },
      "条件运算符 ?:": { kp: ["分支结构"], stem: ["?:", "条件运算符", "三目"], bucket: ["运算符"] },
      "数组作为函数参数": { kp: ["数组", "函数", "指针与数组"] },
      "指针引用数组": { kp: ["指针", "指针与数组", "数组"] },
      "指针引用字符串": { kp: ["指针", "字符串", "指针与数组"] },
      "函数指针": { kp: ["指针", "函数"], stem: ["函数指针"] },
      "结构体数组": { kp: ["结构体", "数组"] },
      "共用体 union": { kp: ["共用体", "结构体"], stem: ["union", "共用体"] },
      "枚举 enum": { kp: ["数据类型", "常量"], stem: ["enum", "枚举"] },
      "函数声明与函数原型": { kp: ["函数"], stem: ["函数声明", "原型"] },
      "循环嵌套与 break/continue": { kp: ["嵌套循环", "循环", "break"], stem: ["break", "continue", "嵌套"] },
      "文件顺序读写": { kp: ["文件", "文件操作", "文件指针"], stem: ["fread", "fwrite", "fgets", "fputs"] },
      "文件随机读写 fseek/ftell": { kp: ["文件", "文件操作", "文件指针"], stem: ["fseek", "ftell", "rewind"] }
    },
    "计算机网络基础": {
      "网络体系结构": { kp: ["网络体系结构", "OSI模型", "OSI", "OSI参考模型", "TCP/IP模型", "分层"] },
      "IP 地址分类": { kp: ["IP地址分类", "IP地址"], stem: ["A类", "B类", "C类", "127001"] },
      "网络号 / 广播号 / 主机数": { kp: ["IP与子网", "子网掩码", "子网划分"], stem: ["网络号", "广播地址", "主机数", "子网掩码"], bucket: ["IP地址"] },
      "子网划分": { kp: ["子网划分", "IP与子网", "子网掩码"], stem: ["子网", "CIDR", "前缀"] },
      "端口号": { kp: ["端口", "应用层服务"], stem: ["端口号", "80", "443", "21", "22"] },
      "TCP 与 UDP": { kp: ["TCP", "UDP", "UDP特点", "传输层"] },
      "三次握手 / 四次挥手": { kp: ["TCP三次握手", "TCP", "传输层"], stem: ["三次握手", "四次挥手", "SYN", "ACK", "FIN"] },
      "ARP 协议": { kp: ["ARP"], stem: ["ARP", "MAC地址解析"] },
      "DNS 协议": { kp: ["DNS"], stem: ["DNS", "域名解析"] },
      "DHCP 协议": { kp: ["DHCP"], stem: ["DHCP", "自动分配", "租约"] },
      "交换机与路由器": { kp: ["网络层", "数据链路层", "VLAN"], stem: ["交换机", "路由器", "转发"] },
      "私网 IP 地址": { kp: ["私有地址", "IP地址分类", "IP与子网"], stem: ["192168", "17216", "私有地址", "私网"] },
      "以太网帧": { kp: ["以太网", "数据链路层", "MAC地址"], stem: ["以太网帧", "帧格式", "MAC"] },
      "路由最长前缀匹配": { kp: ["路由", "网络层"], stem: ["最长前缀", "最长匹配"] },
      "拥塞控制": { kp: ["TCP", "传输层"], stem: ["拥塞", "慢启动", "拥塞避免", "滑动窗口"] },
      "IPv6 基础": { kp: ["IP地址", "网络层"], stem: ["IPv6", "128位", "冒分十六进制"] },
      "CIDR 与路由聚合": { kp: ["IP与子网", "子网划分", "路由"], stem: ["CIDR", "路由聚合", "超网", "前缀长度"] },
      "ICMP 与 ping/traceroute": { kp: ["ICMP", "网络层"], stem: ["ICMP", "ping", "traceroute", "tracert"] },
      "流量控制与滑动窗口": { kp: ["传输层", "TCP"], stem: ["流量控制", "滑动窗口", "窗口"] },
      "HTTP / HTTPS": { kp: ["WWW", "应用层服务", "应用层"], stem: ["HTTP", "HTTPS", "状态码", "请求"] },
      "FTP / SMTP / POP3/IMAP": { kp: ["应用层服务", "应用层"], stem: ["FTP", "SMTP", "POP3", "IMAP", "邮件"] },
      "传输层 PDU 与封装": { kp: ["传输层", "封装", "TCP", "UDP"], stem: ["PDU", "报文段", "封装"] },
      "应用层常见协议场景": { kp: ["应用层服务", "应用层", "端口"] },
      "VLAN 与 NAT 概念": { kp: ["VLAN", "网络层"], stem: ["VLAN", "NAT", "地址转换"] },
      "子网划分综合例题": { kp: ["子网划分", "IP与子网", "子网掩码"], stem: ["子网", "网络号", "广播"] },
      "物理层基本概念": { kp: ["物理层"] },
      "电路交换与存储转发包交换": { kp: ["网络分类", "物理层"], stem: ["电路交换", "分组交换", "存储转发", "包交换"] },
      "传输介质类型": { kp: ["传输介质", "物理层"], stem: ["双绞线", "光纤", "同轴", "无线"] },
      "数据编码基本方法": { kp: ["物理层", "传输介质"], stem: ["编码", "曼彻斯特", "NRZ", "调制"] },
      "多路复用": { kp: ["物理层", "传输介质"], stem: ["多路复用", "频分", "时分", "波分"] },
      "数据链路层差错控制": { kp: ["数据链路层", "数据链路"], stem: ["差错控制", "CRC", "校验", "重传"] },
      "数据链路层功能与服务": { kp: ["数据链路层", "数据链路"] },
      "CSMA/CD 工作原理": { kp: ["以太网", "数据链路层"], stem: ["CSMA/CD", "冲突检测", "载波监听"] },
      "RIP 与 OSPF 路由协议": { kp: ["路由", "网络层"], stem: ["RIP", "OSPF", "跳数", "链路状态"] },
      "二层交换机基本配置（了解）": { kp: ["VLAN", "数据链路层", "以太网"], stem: ["交换机", "VLAN", "配置"] }
    }
  };

  const FORMULA_BATCH = 20;        // 公式专练每批题数（手机端单卷节奏）
  const FORMULA_MAX_IDS = 200;     // 单公式关联题安全上限（按相关度排序后保留）
  const FORMULA_BATCH_LS_KEY = "gxzsb.formulaBatch.v1"; // 公式批次进度独立存储（仅公式外层 UI 状态，不碰题库/会话缓存）
  let _formulaLinkCache = null;
  // 公式批次进度持久化：独立 key + schema 校验 + 静默降级；任何异常都回退纯内存，绝不影响题库/做题主链路
  function loadFormulaBatchStore() {
    try {
      const raw = localStorage.getItem(FORMULA_BATCH_LS_KEY);
      if (raw == null) return {};
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
      const out = {};
      Object.keys(obj).forEach(function (k) {
        const v = obj[k];
        if (typeof k === "string" && k.indexOf("::") >= 0 && Number.isInteger(v) && v >= 0) out[k] = v;
      });
      return out;
    } catch (e) { return {}; }
  }
  function persistFormulaBatch() {
    try { localStorage.setItem(FORMULA_BATCH_LS_KEY, JSON.stringify(state.formulaBatch || {})); } catch (e) {}
  }
  try { Object.assign(state.formulaBatch, loadFormulaBatchStore()); } catch (e) {}
  function formulaNorm(s) {
    return String(s == null ? "" : s).toLowerCase()
      .replace(/[（）()\s\/、，,。.;；:：·\-—_"'“”‘’\[\]{}<>]/g, "");
  }
  function formulaLinkKey(subj, name) { return subj + "::" + name; }
  function computeFormulaLinks() {
    // 数据版本校验：题库/公式手册在启动期可能异步就绪，空结果不得固化缓存
    const qLen = Q ? Q.length : 0;
    let fCount = 0;
    try {
      const FB0 = (window.STUDY_DATA && window.STUDY_DATA.FORMULA_BOOK) || {};
      Object.keys(FB0).forEach(function (s) { (FB0[s] || []).forEach(function (g) { fCount += (g.items || []).length; }); });
    } catch (e) {}
    if (_formulaLinkCache && _formulaLinkCache._qLen === qLen && _formulaLinkCache._fCount === fCount) return _formulaLinkCache;
    if (qLen === 0 || fCount === 0) return new Map();
    const cache = new Map();
    cache._qLen = qLen;
    cache._fCount = fCount;
    const RULES = FORMULA_LINK_RULES || {};
    Object.keys(RULES).forEach(function (subj) {
      const qs = Q.filter(function (q) { return q.subject === subj; });
      // 预归一化题干/考点/标签，避免逐公式重复计算（只读，不写回 Q）
      const qn = new Map();
      qs.forEach(function (q) {
        qn.set(q.id, {
          kp: formulaNorm(q.knowledgePoint),
          tags: formulaNorm((q.tags || []).join(" ")),
          stem: formulaNorm(q.stem)
        });
      });
      const ruleMap = new Map();
      Object.keys(RULES[subj]).forEach(function (n) { ruleMap.set(formulaNorm(n), RULES[subj][n]); });
      const book = ((window.STUDY_DATA && window.STUDY_DATA.FORMULA_BOOK) || {})[subj] || [];
      book.forEach(function (g) {
        (g.items || []).forEach(function (it) {
          const name = it.name || "";
          const nn = formulaNorm(name);
          const scored = new Map();
          const add = function (id, score) { if (id) scored.set(id, Math.max(scored.get(id) || 0, score)); };
          const rule = ruleMap.get(nn);
          qs.forEach(function (q) {
            const n = qn.get(q.id);
            if (!n) return;
            if (rule) {
              // 专属考点（92）
              (rule.kp || []).forEach(function (k) {
                const nk = formulaNorm(k);
                if (nk && (n.kp === nk || n.kp.indexOf(nk) >= 0 || n.tags.indexOf(nk) >= 0)) add(q.id, 92);
              });
              // 标签（82）
              (rule.tag || []).forEach(function (t) {
                const nt = formulaNorm(t);
                if (nt && n.tags.indexOf(nt) >= 0) add(q.id, 82);
              });
              // 题干强标志词（86，排他性信号：时态标志/公式特征/专业术语）
              (rule.stem || []).forEach(function (s) {
                const ns = formulaNorm(s);
                if (ns && ns.length >= 2 && n.stem.indexOf(ns) >= 0) add(q.id, 86);
              });
              // 共享大桶考点（48，仅作补充，避免与专属同分造成跨公式重复）
              (rule.bucket || []).forEach(function (k) {
                const nk = formulaNorm(k);
                if (nk && (n.kp === nk || n.kp.indexOf(nk) >= 0)) add(q.id, 48);
              });
            }
            // L1 自动匹配：公式名 ↔ 考点(70/66)/标签(60)，降权并收紧子串方向，避免短泛词误配（如“三角函数”误含“函数”）
            if (nn.length >= 3) {
              if (n.kp && n.kp.length >= 2) {
                if (n.kp === nn) add(q.id, 70);
                else if (n.kp.indexOf(nn) >= 0) add(q.id, 70);
                else if (nn.indexOf(n.kp) >= 0 && n.kp.length >= 3) add(q.id, 66);
              }
              const rawTags = q.tags || [];
              for (let i = 0; i < rawTags.length; i++) {
                const t = formulaNorm(rawTags[i]);
                if (t.length >= 3 && (t === nn || t.indexOf(nn) >= 0 || nn.indexOf(t) >= 0)) { add(q.id, 60); break; }
              }
            }
          });
          const ids = Array.from(scored.entries())
            .sort(function (a, b) { return b[1] - a[1]; })
            .map(function (e) { return e[0]; })
            .slice(0, FORMULA_MAX_IDS);
          if (ids.length) cache.set(formulaLinkKey(subj, name), { ids: ids, count: ids.length });
        });
      });
    });
    _formulaLinkCache = cache;
    return cache;
  }
  function getFormulaLink(subj, name) {
    return computeFormulaLinks().get(formulaLinkKey(subj, name)) || null;
  }
  // 公式卡 mini 预览专用：把题干压成可读纯文本（仅外层摘要，不改题库数据/做题页 mathHtml 渲染）
  function formulaQPlain(q) {
    let t = String(q.stem || "")
      .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&[a-zA-Z#0-9]+;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    // 轻量 LaTeX 归一化（仅公式卡 mini 预览摘要）：先映射函数名/符号，再转 \frac，最后清残余命令
    t = t
      .replace(/\\?sqrt\s*\{([^{}]*)\}/g, "√($1)")
      .replace(/\\?sqrt\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g, "$1次√($2)")
      .replace(/\\(?:cdot|cdotp)/g, "·").replace(/\\times/g, "×").replace(/\\div/g, "÷")
      .replace(/\\pm/g, "±").replace(/\\mp/g, "∓").replace(/\\le(?:q)?/g, "≤").replace(/\\ge(?:q)?/g, "≥")
      .replace(/\\neq/g, "≠").replace(/\\approx/g, "≈").replace(/\\equiv/g, "≡").replace(/\\infty/g, "∞")
      .replace(/\\pi/g, "π").replace(/\\theta/g, "θ").replace(/\\alpha/g, "α").replace(/\\beta/g, "β")
      .replace(/\\gamma/g, "γ").replace(/\\delta/g, "δ").replace(/\\lambda/g, "λ").replace(/\\mu/g, "μ")
      .replace(/\\sigma/g, "σ").replace(/\\omega/g, "ω").replace(/\\phi/g, "φ").replace(/\\eta/g, "η")
      .replace(/\\to\b/g, "→").replace(/\\rightarrow/g, "→").replace(/\\Rightarrow/g, "⇒")
      .replace(/\\sum/g, "Σ").replace(/\\int/g, "∫").replace(/\\partial/g, "∂")
      .replace(/\\(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|lg|exp|lim|max|min|det|gcd|mod)\b/g, "$1")
      .replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|limits|nolimits|mathrm|mathbf|text)\b/g, "");
    // \frac 或裸 frac{num}{den} → (num)/(den)（前导反斜杠可选，兼容题库早期裸 frac 文本），循环处理一层嵌套
    for (let i = 0; i < 3; i++) {
      const before = t;
      t = t.replace(/\\?(?:dfrac|tfrac|frac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)");
      if (t === before) break;
    }
    t = t
      .replace(/\\[a-zA-Z]+/g, "")   // 其余未映射命令名直接去掉，避免裸 \cmd 碎片
      .replace(/_\{([^{}]*)\}/g, "_$1")   // 下标去花括号
      .replace(/\^\{([^{}]*)\}/g, "^$1")  // 上标去花括号
      .replace(/[{}]/g, "")          // 残留分组花括号去掉
      .replace(/\s+/g, " ").trim();
    return t.length > 60 ? t.slice(0, 60) + "…" : t;
  }
  // 公式卡片关联条 + 前 3 题预览（只读展示，点击单题走 startSession）
  function formulaLinkBlock(subj, it) {
    const link = getFormulaLink(subj, it.name);
    const n = link ? link.count : 0;
    let head;
    if (n > 0) {
      head = '<button class="f-link-badge is-on" data-act="formula-toggle" type="button" aria-expanded="false">' +
        '关联练习题 <b>' + n + '</b> 道<span class="f-link-arrow">▾</span></button>';
    } else {
      head = '<span class="f-link-badge is-off" title="该公式暂无精准关联题，可点下方「练相关题」按科目练习">暂无精准关联 · 可按科目练</span>';
    }
    let preview = "";
    if (n > 0) {
      const qs = link.ids.slice(0, 3).map(qById).filter(Boolean);
      preview = '<div class="f-link-preview hidden">' + qs.map(function (q) {
        return '<button class="f-q-mini" data-act="formula-q" data-id="' + attr(q.id) + '" type="button">' +
          '<span class="f-q-type">' + esc(q.typeLabel || q.type || "题") + '</span>' +
          '<span class="f-q-txt">' + esc(formulaQPlain(q)) + '</span></button>';
      }).join("") +
        '<div class="f-link-more">点击题目可直接跳转练习 · 共 ' + n + ' 道' + (n > FORMULA_BATCH ? '，每批 ' + FORMULA_BATCH + ' 道，点下方「练相关题」分批刷完' : '') + '</div></div>';
    }
    return '<div class="f-link-row" data-has-link="' + (n > 0 ? "1" : "0") + '">' + head + '</div>' + preview;
  }
  function applyFormulaOnlyFilter() {
    const only = !!state.formulaOnly;
    document.querySelectorAll("#fList .f-link-row").forEach(function (row) {
      const card = row.closest(".f-item");
      if (!card) return;
      const has = row.getAttribute("data-has-link") === "1";
      card.style.display = (!only || has) ? "" : "none";
    });
    const btn = document.querySelector(".f-only-chip");
    if (btn) btn.classList.toggle("is-active", only);
  }
  // 公式专练分批信息：总数/总批数/下一批 index（state.formulaBatch 仅内存记忆，末批后循环回第 1 批）
  function formulaBatchInfo(subj, name) {
    const key = formulaLinkKey(subj, name);
    const link = getFormulaLink(subj, name);
    const total = link && link.ids ? link.ids.length : 0;
    const totalBatches = Math.max(1, Math.ceil(total / FORMULA_BATCH));
    let next = state.formulaBatch[key] || 0;
    if (next >= totalBatches) next = 0;
    return { key: key, total: total, totalBatches: totalBatches, nextIndex: next };
  }
  // 「练相关题」：优先精准关联 ids 分批组卷；无则运行时多级兜底；最终按科目组卷，绝不跳空页
  function runFormulaPractice(subj, name, batchIndex) {
    const key = formulaLinkKey(subj, name);
    const link = getFormulaLink(subj, name);
    const allIds = (link && link.ids ? link.ids : []);
    if (allIds.length) {
      const totalBatches = Math.max(1, Math.ceil(allIds.length / FORMULA_BATCH));
      let bi = (batchIndex == null ? (state.formulaBatch[key] || 0) : batchIndex);
      if (bi >= totalBatches) bi = 0;
      const start = bi * FORMULA_BATCH;
      const ids = allIds.slice(start, start + FORMULA_BATCH);
      const title = allIds.length > FORMULA_BATCH
        ? "公式专练 · " + name + "（第" + (bi + 1) + "/" + totalBatches + "批）"
        : "公式专练 · " + name;
      startSession({ ids: ids, title: title });
      // V5.3.5 外层会话标记：供练习报告页渲染「练下一批」。仅挂内存 session（saveSession 白名单不含此字段，
      // 不持久化、不参与判分/恢复）；仅精准分批（total>20）会话挂载，兜底/小公式/普通练习均不挂。
      if (state.session) {
        state.session.formulaBatch = { subj: subj, name: name, bi: bi, totalBatches: totalBatches };
      }
      state.formulaBatch[key] = bi + 1;  // 记忆下一批；末批后由 formulaBatchInfo/此处取模回 0
      persistFormulaBatch();             // V5.3.4 持久化到独立 LS，刷新/重开不丢批次进度
      return;
    }
    const pool = Q.filter(function (q) { return q.subject === subj; });
    let p = pool.filter(function (q) { return q.knowledgePoint === name; });
    if (!p.length) {
      const nn = formulaNorm(name);
      p = pool.filter(function (q) { const k = formulaNorm(q.knowledgePoint); return k && (k === nn || k.indexOf(nn) >= 0 || nn.indexOf(k) >= 0); });
    }
    if (!p.length) p = pool.filter(function (q) { return String(q.stem || "").indexOf(name) >= 0; });
    if (p.length) {
      startSession({ ids: shuffle(p).slice(0, FORMULA_BATCH).map(function (q) { return q.id; }), title: "公式专练 · " + name });
      return;
    }
    const subjPool = Q.filter(function (q) { return q.subject === subj; });
    if (subjPool.length) {
      toastLite("该公式暂无精准关联题，已为你组「" + subj + "」练习");
      startSession({ ids: shuffle(subjPool).slice(0, 10).map(function (q) { return q.id; }), title: "公式速查 · " + subj });
    } else {
      toastLite("暂无练习题");
    }
  }

    // 公式列表渲染：切分组时只更新 #fList，不重建整个页面（导航条不闪）
  function buildFListHTML(cur) {
    const book = (window.STUDY_DATA && window.STUDY_DATA.FORMULA_BOOK) || {};
    const groups = book[cur] || [];
    const sc = subjOf(cur);
    const isEnLang = cur === "英语";
    const ft = function (s) { return isEnLang ? escKeep(String(s == null ? "" : s)) : mathHtml(s); };
    const bodyHtml = function (f) {
      const raw = String(f == null ? "" : f);
      const parts = raw.split(/[；;]/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (parts.length <= 1) return '<div class="f-single">' + ft(raw) + "</div>";
      return parts.map(function (l) { return '<div class="f-line">' + ft(l) + "</div>"; }).join("");
    };
    const selGi = (state.formulaGroupSel == null || state.formulaGroupSel < 0) ? -1 : state.formulaGroupSel;
    const showGroups = selGi < 0 ? groups : [groups[selGi]].filter(Boolean);
    return showGroups
      .map(
        (grp) => `<div class="formula-group">
          <div class="formula-group-title">
            <span class="line" style="background:${sc.color}"></span>
            <span class="formula-group-name">${esc(grp.key)}</span>
            <span class="muted">（${grp.items.length}）</span>
          </div>
          ${grp.items
            .map(
              (it) => `<div class="f-card f-item" style="border-left:3px solid ${sc.color}">
                <div class="f-head">
                  <span class="f-name">${esc(it.name)}</span>
                  ${it.out || /超纲|选学|语法拓展/.test(it.name || "") ? `<span class="chip chip-out" title="超出 2027 考纲核心范围">${/语法拓展/.test(it.name || "") ? "语法拓展" : "超纲·选学"}</span>` : ""}
                  <span class="chip chip-soft" style="background:${sc.color}18;color:${sc.color};border:0">${sc.short}</span>
                </div>
                <div class="f-body">${bodyHtml(it.formula)}</div>
                ${it.plain ? `<div class="f-row"><span class="f-tag plain">说人话</span><div class="f-txt">${ft(it.plain)}</div></div>` : ""}
                <div class="f-row"><span class="f-tag">怎么用</span><div class="f-txt">${ft(it.use)}</div></div>
                ${it.work && it.work.length ? `
                  <div class="f-example">
                    <div class="f-example-h"><span class="f-example-badge">例题详解</span></div>
                    <div class="f-example-q">${ft(it.example)}</div>
                    <ol class="f-example-work">${it.work.map((w) => `<li>${ft(w)}</li>`).join("")}</ol>
                    ${it.answer ? `<div class="f-example-a"><span>答案</span><b>${ft(it.answer)}</b></div>` : ""}
                  </div>` : `
                  ${it.example ? `<div class="f-row"><span class="f-tag ex">例题</span><div class="f-txt">${ft(it.example)}</div></div>` : ""}
                  ${it.steps && it.steps.length ? `<div class="f-row"><span class="f-tag step">步骤</span><div class="f-txt"><ol class="f-steps">${it.steps.map((s) => `<li>${ft(s)}</li>`).join("")}</ol></div></div>` : ""}
                  ${it.answer ? `<div class="f-row"><span class="f-tag ok">答案</span><div class="f-txt"><b>${ft(it.answer)}</b></div></div>` : ""}`}
                ${it.tip ? `<div class="f-row"><span class="f-tag tip">应试口诀</span><div class="f-txt">${ft(it.tip)}</div></div>` : ""}
                <div class="f-row"><span class="f-tag bad">易错</span><div class="f-txt">${ft(it.wrong)}</div></div>
                ${formulaLinkBlock(cur, it)}
                <div class="f-actions">
                  ${(function () { const bi = formulaBatchInfo(cur, it.name); const label = bi.total > FORMULA_BATCH ? ("练相关题 · 第" + (bi.nextIndex + 1) + "/" + bi.totalBatches + "批") : "练相关题"; return '<button class="btn btn-primary btn-sm" data-act="formula-practice" data-subj="' + attr(cur) + '" data-name="' + attr(it.name) + '" data-batch="' + bi.nextIndex + '" type="button">' + label + '</button>'; })()}
                  <button class="btn btn-ghost btn-sm" data-act="copy" data-t="${attr(it.formula)}" type="button">复制公式</button>
                </div>
              </div>`
            )
            .join("")}
        </div>`
      )
      .join("");
  }

  function viewResources() {
    setTitle("学习资料", true);
    const groups = [
      {
        subj: "C 语言",
        items: [
          { name: "C语言中文网", desc: "从入门到指针/结构体，中文循序渐进", url: "http://c.biancheng.net/c/" },
          { name: "菜鸟教程 · C语言", desc: "边学边练，适合打基础语法", url: "https://www.runoob.com/cprogramming/c-tutorial.html" }
        ]
      },
      {
        subj: "电子电工技术基础",
        items: [
          { name: "中国大学MOOC · 电工学（哈工大）", desc: "电路基础+模电+数电，国家级精品课，免费", url: "https://www.icourse163.org/course/HIT-1001998009" },
          { name: "中国大学MOOC（搜电工电子）", desc: "西安交大等高校公开课，免费注册即看", url: "https://www.icourse163.org/" }
        ]
      },
      {
        subj: "计算机网络",
        items: [
          { name: "中国大学MOOC · 搜计算机网络", desc: "国家精品课免费看，含TCP/IP/HTTP", url: "https://www.icourse163.org/" }
        ]
      },
      {
        subj: "前端拓展",
        items: [
          { name: "现代 JavaScript 教程", desc: "免费开源中文教程，从基础到 Promise/异步", url: "https://zh.javascript.info/" },
          { name: "MDN Web Docs", desc: "HTML/CSS/JS 权威参考，官方免费", url: "https://developer.mozilla.org/zh-CN/docs/Web" }
        ]
      },
      {
        subj: "开源仓库（GitHub）",
        items: [
          { name: "TheAlgorithms/C", desc: "C语言算法/数据结构开源练习，边看边写", url: "https://github.com/TheAlgorithms/C" },
          { name: "huihut/interview", desc: "C/C++/计网知识点开源总结，面试级复习", url: "https://github.com/huihut/interview" }
        ]
      },
      {
        subj: "广西官方（政策/院校以这里为准）",
        items: [
          { name: "广西招生考试院", desc: "专升本政策、报名、成绩官方发布，唯一权威源", url: "https://www.gxeea.cn/" }
        ]
      }
    ];
    return `
      <div class="section-title">免费学习资料</div>
      <p class="muted" style="font-size:12.5px;margin:-6px 0 12px">点开跳官方 / 正版免费源，本站不存文件。</p>
      ${groups.map(function (g) {
        return `
        <div class="card" style="padding:14px 16px;margin-bottom:12px">
          <div style="font-weight:750;margin-bottom:10px">${esc(g.subj)}</div>
          ${g.items.map(function (it) {
            return `
            <a href="${attr(it.url)}" target="_blank" rel="noopener" style="display:block;padding:12px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;text-decoration:none;color:var(--text)">
              <div style="display:flex;align-items:center;gap:8px">
                <div style="font-weight:650;flex:1;min-width:0">${esc(it.name)}</div>
                <span class="muted" style="flex-shrink:0" aria-hidden="true">→</span>
              </div>
              <div style="font-size:12px;color:var(--text-sub);margin-top:2px">${esc(it.desc)}</div>
            </a>`;
          }).join("")}
        </div>`;
      }).join("")}
      <p class="muted" style="font-size:12px;margin-top:8px">注：以上均为官方/公开免费资源，链接失效告诉我。付费教材请用学校正版。</p>
    `;
  }

  function viewFormula() {
    setTitle("公式速查", true);
    const book = (window.STUDY_DATA && window.STUDY_DATA.FORMULA_BOOK) || {};
    const PUB = ["高等数学", "英语"];
    const MAJ = ["电工电子技术基础", "C语言程序设计", "计算机网络基础"];
    const g = state.formulaGroup === "major" ? "major" : "public";
    const list = g === "public" ? PUB : MAJ;
    const cur = list.indexOf(state.formulaTab) >= 0 ? state.formulaTab : list[0];
    const groups = book[cur] || [];
    const selGi = (state.formulaGroupSel == null || state.formulaGroupSel < 0) ? -1 : state.formulaGroupSel;
    const showGroups = selGi < 0 ? groups : [groups[selGi]].filter(Boolean);
    const sc = subjOf(cur);
    const isEnLang = cur === "英语";
    const ft = function (s) { return isEnLang ? escKeep(String(s == null ? "" : s)) : mathHtml(s); };
    // 公式正文：多个公式（；/;分隔）各自独占一行，单个公式居中
    const bodyHtml = function (f) {
      const raw = String(f == null ? "" : f);
      const parts = raw.split(/[；;]/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (parts.length <= 1) return '<div class="f-single">' + ft(raw) + "</div>";
      return parts.map(function (l) { return '<div class="f-line">' + ft(l) + "</div>"; }).join("");
    };
    return `
      <div class="formula-page">
      <div class="seg-top">
        <button class="seg-top-btn ${g === "public" ? "is-active" : ""}" data-act="fgroup" data-v="public" type="button">公共课</button>
        <button class="seg-top-btn ${g === "major" ? "is-active" : ""}" data-act="fgroup" data-v="major" type="button">专业课</button>
      </div>
      <p class="muted" style="font-size:12px;margin:8px 0 12px">
        ${g === "public" ? "公共基础课 · 高等数学 + 英语 · 各 150 分" : "专业基础综合课 · 电工 + C语言 + 计网 · 合卷 300 分"}
      </p>

      <div class="chip-row" style="margin-bottom:12px">
        ${list
          .map(
            (t) =>
              `<button class="chip ${t === cur ? "is-active" : ""}" data-act="ftab" data-v="${attr(t)}" type="button" style="${t === cur ? "background:" + subjOf(t).color + ";border-color:" + subjOf(t).color : ""}">${subjOf(t).short || t}</button>`
          )
          .join("")}
      </div>

      <input class="input" id="fq" placeholder="搜索公式 / 例题 / 易错…" style="margin-bottom:12px" />

      <div class="subject-banner ${sc.cls}">
        <span class="swatch"></span>
        <strong>${esc(cur)}</strong>
        <span class="muted">${groups.reduce((a, x) => a + x.items.length, 0)} 条公式</span>
      </div>

      <div class="fnav-row">
        <button class="chip fnav-chip ${selGi < 0 ? "is-active" : ""}" data-act="fnav" data-gi="-1" type="button">全部</button>
        ${groups
          .map(
            (grp, gi) =>
              `<button class="chip fnav-chip ${gi === selGi ? "is-active" : ""}" data-act="fnav" data-gi="${gi}" type="button">${esc(grp.key)} <span class="muted">${grp.items.length}</span></button>`
          )
          .join("")}
      </div>

      <div class="f-only-row">
        <button class="chip f-only-chip ${state.formulaOnly ? "is-active" : ""}" data-act="formula-only" type="button">只看有精准关联题的公式</button>
      </div>

      <div id="fList">
        ${buildFListHTML(cur)}
      </div>
      <div class="empty hidden" id="fEmpty">没有匹配的公式</div>
      </div>
    `;
  }

  function viewExamInfo() {
    setTitle("考试结构", true);
    return `
      <div class="card">
        <strong>公共基础课</strong>
        <p class="muted" style="font-size:13px;margin-top:8px">高等数学：150 分，单独考试<br/>英语：150 分，单独考试</p>
      </div>
      <div class="card">
        <strong>专业基础综合课</strong>
        <p class="muted" style="font-size:13px;margin-top:8px">合卷 300 分 / 150 分钟<br/>电工电子约 100 · C语言约 100 · 计算机网络约 100</p>
      </div>
      <div class="card">
        <strong>考试时间</strong>
        <p class="muted" style="font-size:13px;margin-top:8px">2027 年 4 月 17–18 日</p>
      </div>
      <button class="btn btn-primary btn-block" data-nav="schools" type="button" style="margin-bottom:12px">🏫 招生院校查询（28所·含51大类对口标记）</button>
      <div class="disclaimer">公共课和专业课分开复习更高效。</div>
    `;
  }

  /* ========== 院校查询（P3：广西专升本招生院校，纯前端 JSON） ========== */
  /* 数据来源：广西招生考试院 2026 年普通高校专升本招生计划（36所，约5.19万人）
     改革三年趋势：2024=5.2万(首届新政策) / 2025=5.31万 / 2026≈5.19万 */
  const SCHOOLS_TREND = [
    { year: "2024", label: "改革首届", total: "5.2万", note: "新政策首年，21所本科" },
    { year: "2025", label: "扩招稳定", total: "5.31万", note: "公办22+民办11=33所" },
    { year: "2026", label: "最新计划", total: "5.19万", note: "36所，新增3所公办职业本科" },
  ];
  const SCHOOLS_DATA = [
    /* ---- 公办（15所）—— majors 只列 51 电子与信息大类能报的专业 ---- */
    { name: "桂林电子科技大学", city: "桂林", tier: "公办本科", plan26: 1500, plan25: 1500, itMajor: true, url: "https://www.guet.edu.cn/zs/2023/0131/c2195a26259/pagem.htm", majors: ["电子信息科学与技术", "电信工程及管理", "人工智能", "网络工程", "数据科学与大数据技术"], note: "51大类对口约950人，IT类绝对王牌，6000-7500元/年", majorUrls: { "电子信息科学与技术": "https://www.guet.edu.cn/zs/2023/0131/c2195a26259/pagem.htm", "电信工程及管理": "https://www.guet.edu.cn/zs/2023/0131/c2196a26260/pagem.htm", "人工智能": "https://www.guet.edu.cn/zs/2023/0131/c2191a26253/pagem.htm", "网络工程": "https://www.guet.edu.cn/zs/2023/0131/c2197a26261/pagem.htm", "数据科学与大数据技术": "https://www.guet.edu.cn/zs/2189/listm.htm" } },
    { name: "桂林理工大学", city: "桂林", tier: "公办本科", plan26: 1000, plan25: 1000, itMajor: true, url: "https://zj.glut.edu.cn/info/1059/1319.htm", majors: ["数据科学与大数据技术(南宁分校)"], note: "51大类对口约137人，10000元/年(南宁扶绥分校)" },
    { name: "广西民族大学", city: "南宁", tier: "公办本科", plan26: 2000, plan25: 1300, itMajor: true, url: "https://ai.gxmzu.edu.cn/info/1003/37421.htm", majors: ["计算机科学与技术(武鸣校区)"], note: "51大类对口约275人，5520元/年，不录色盲色弱" },
    { name: "广西科技师范学院", city: "来宾", tier: "公办本科", plan26: 2200, plan25: 2000, itMajor: true, url: "https://sjy.gxstnu.edu.cn/info/1008/12822.htm", majors: ["电子信息工程", "计算机科学与技术", "软件工程", "物联网工程", "数据科学与大数据技术"], note: "51大类对口约750人，公办4600元/年，性价比首选", majorUrls: { "电子信息工程": "https://jdy.gxstnu.edu.cn/info/1042/2726.htm", "软件工程": "https://sjy.gxstnu.edu.cn/zyjs/rjgc.htm", "物联网工程": "https://sjy.gxstnu.edu.cn/zyjs/wlwgc.htm", "数据科学与大数据技术": "https://sjy.gxstnu.edu.cn/zyjs/sjkxydsjjs.htm" } },
    { name: "北部湾大学", city: "钦州", tier: "公办本科", plan26: 3200, plan25: 695, itMajor: true, url: "https://ceie.bbgu.edu.cn/info/1093/1813.htm", majors: ["电子信息工程", "人工智能", "计算机科学与技术", "物联网工程"], note: "2026大幅扩招(695→3200)，51大类对口约330人，4600元/年", majorUrls: { "电子信息工程": "https://ceie.bbgu.edu.cn/info/1093/1809.htm", "人工智能": "https://ceie.bbgu.edu.cn/info/1160/3490.htm", "物联网工程": "https://ceie.bbgu.edu.cn/info/1121/3313.htm" } },
    { name: "梧州学院", city: "梧州", tier: "公办本科", plan26: 1000, plan25: 1200, itMajor: true, url: "https://ai.gxuwz.edu.cn/info/1097/4112.htm", majors: ["电子信息工程", "通信工程"], note: "51大类对口约80人，4593元/年", majorUrls: { "通信工程": "https://ai.gxuwz.edu.cn/info/1097/4113.htm" } },
    { name: "百色学院", city: "百色", tier: "公办本科", plan26: 2300, plan25: 500, itMajor: true, url: "https://zs.bsuc.edu.cn/info/1043/3186.htm", majors: ["数据科学与大数据技术(东合校区)"], note: "2026大幅扩招(500→2300)，51大类对口约50人，4600元/年" },
    { name: "河池学院", city: "河池", tier: "公办本科", plan26: 1300, plan25: 550, itMajor: true, url: "https://jx.hcnu.edu.cn/info/1127/4702.htm", majors: ["计算机科学与技术"], note: "51大类对口约67人，4600元/年，不招色盲" },
    { name: "广西民族师范学院", city: "崇左", tier: "公办本科", plan26: 1800, plan25: 1400, itMajor: true, url: "https://zsw.gxnun.edu.cn/info/1164/1180.htm", majors: ["电子信息工程", "通信工程", "计算机科学与技术"], note: "51大类对口约191人，4600元/年", majorUrls: { "电子信息工程": "https://wdxy.gxnun.edu.cn/xygk/xyjj.htm", "通信工程": "https://zsw.gxnun.edu.cn/info/1205/3108.htm", "计算机科学与技术": "https://zsw.gxnun.edu.cn/info/1205/3108.htm" } },
    { name: "广西财经学院", city: "南宁", tier: "公办本科", plan26: 6200, plan25: 5800, itMajor: true, url: "https://www.gxufe.edu.cn/www/subWebSites/zsxx/detail.html?informationid=1429501", majors: ["人工智能(明秀)", "计算机科学与技术", "数字媒体技术", "数据科学与大数据技术"], note: "51大类对口约684人，4600元/年，南宁市区", majorUrls: { "人工智能(明秀)": "https://www.gxufe.edu.cn/www/subWebSites/dsjxy/detail-2.html?informationid=1018832", "数字媒体技术": "https://www.gxufe.edu.cn/www/subWebSites/zsxx/detail.html?informationid=1429409", "数据科学与大数据技术": "https://www.gxufe.edu.cn/www/subWebSites/zsxx/detail.html?informationid=1429499" } },
    { name: "桂林航天工业学院", city: "桂林", tier: "公办本科", plan26: 1300, plan25: 0, itMajor: true, url: "https://zsw.guat.edu.cn/info/1030/1208.htm", majors: ["电子信息工程", "通信工程", "软件工程", "数字媒体技术"], note: "2026新增公办，51大类对口约266人，4600-10000元/年", majorUrls: { "通信工程": "https://dept4.guat.edu.cn/info/1158/1019.htm", "软件工程": "https://dept7.guat.edu.cn/info/1175/3064.htm", "数字媒体技术": "https://art.guat.edu.cn/info/1133/1638.htm" } },
    { name: "广西农业职业技术大学", city: "南宁", tier: "公办职业本科", plan26: 2500, plan25: 2000, itMajor: true, url: "https://www.gxnzd.edu.cn/xg/zyjs/dzxxgcjs.htm", majors: ["电子信息工程技术", "计算机应用工程", "网络工程技术", "数字媒体技术"], note: "职业本科，51大类对口约316人，7500元/年", majorUrls: { "计算机应用工程": "https://www.gxnzd.edu.cn/xg/info/1044/1722.htm", "网络工程技术": "https://www.gxnzd.edu.cn/xg/info/1044/1722.htm", "数字媒体技术": "https://www.gxnzd.edu.cn/xg/zyjs/szmtjs.htm" } },
    { name: "南宁职业技术大学", city: "南宁", tier: "公办职业本科", plan26: 500, plan25: 0, itMajor: true, url: "https://zs.nnvtu.edu.cn/info/1125/8000.htm", majors: ["软件工程技术(相思湖校区)"], note: "2026新增公办职业本科，51大类对口约200人，7500元/年" },
    { name: "柳州职业技术大学", city: "柳州", tier: "公办职业本科", plan26: 250, plan25: 0, itMajor: true, url: "https://www.lzpu.edu.cn/zsxx/zsbzs", majors: ["工业互联网技术"], note: "2026新增公办职业本科，51大类对口约50人，7494元/年" },
    { name: "桂林旅游学院", city: "桂林", tier: "公办本科", plan26: 1500, plan25: 1000, itMajor: true, url: "https://sjxy.gltu.edu.cn/zsjy.htm", majors: ["数据科学与大数据技术"], note: "51大类对口约90人，9999元/年" },
    /* ---- 民办（9所） ---- */
    { name: "桂林信息科技学院", city: "桂林", tier: "民办本科", plan26: 4400, plan25: 6000, itMajor: true, url: "https://www.guit.edu.cn/zs/info/1021/1580.htm", majors: ["计算机科学与技术", "软件工程", "电子信息工程", "电子信息科学与技术", "通信工程", "网络工程", "人工智能", "物联网工程", "医学信息工程", "虚拟现实技术", "数据科学与大数据技术"], note: "原桂电信科，IT类最强民办，51大类对口约880人，24500元/年", majorUrls: { "通信工程": "https://www.guit.edu.cn/zs/info/1021/1581.htm", "网络工程": "https://www.guit.edu.cn/zs/info/1021/1583.htm", "电子信息工程": "https://www.guit.edu.cn/zs/info/1022/1330.htm", "电子信息科学与技术": "https://www.guit.edu.cn/zs/info/1022/1329.htm", "软件工程": "https://www.guit.edu.cn/zs/xyzy/xxgcxy.htm", "人工智能": "https://www.guit.edu.cn/zs/xyzy/xxgcxy.htm", "物联网工程": "https://www.guit.edu.cn/zs/xyzy/xxgcxy.htm", "医学信息工程": "https://www.guit.edu.cn/zs/xyzy/xxgcxy.htm", "虚拟现实技术": "https://www.guit.edu.cn/zs/xyzy/xxgcxy.htm", "数据科学与大数据技术": "https://www.guit.edu.cn/zs/xyzy/xxgcxy.htm" } },
    { name: "南宁理工学院", city: "南宁", tier: "民办本科", plan26: 4900, plan25: 6500, itMajor: true, url: "https://zsc.bwgl.cn/zy/syjs/2025/4/1400000000000053232.htm", majors: ["人工智能", "计算机科学与技术", "电子信息工程", "数据科学与大数据技术"], note: "招生大校，51大类对口约330人，24800元/年", majorUrls: { "计算机科学与技术": "https://zsc.bwgl.cn/zy/syjs/2025/4/1400000000000053251.htm", "数据科学与大数据技术": "https://zsc.bwgl.cn/zy/syjs/2025/4/1400000000000053227.htm" } },
    { name: "广西城市职业大学", city: "崇左", tier: "民办职业本科", plan26: 2000, plan25: 4030, itMajor: true, url: "https://www.gxcvuedu.com/rgznydsjxy/zyjj/zsb/content_9725", majors: ["计算机应用工程", "大数据工程技术", "信息安全与管理"], note: "职业本科，51大类对口约165人，26000元/年" },
    { name: "广西外国语学院", city: "南宁", tier: "民办本科", plan26: 3015, plan25: 4500, itMajor: true, url: "https://sie.gxufl.edu.cn/info/110458", majors: ["人工智能", "计算机科学与技术", "软件工程", "网络工程", "数据科学与大数据技术"], note: "51大类对口约195人，25200元/年", majorUrls: { "人工智能": "https://zs.gxufl.edu.cn/info/103415", "软件工程": "https://sie.gxufl.edu.cn/info/2453", "网络工程": "https://zs.gxufl.edu.cn/info/58144", "数据科学与大数据技术": "https://sie.gxufl.edu.cn/info/110458" } },
    { name: "南宁学院", city: "南宁", tier: "民办本科", plan26: 1300, plan25: 1700, itMajor: true, url: "https://www.unn.edu.cn/", urlDead: "原页面 jsj.unn.edu.cn 已不可达，暂改学校主页", majors: ["计算机科学与技术"], note: "51大类对口约52人，22500元/年" },
    { name: "广西民族大学相思湖学院", city: "南宁", tier: "民办本科", plan26: 2000, plan25: 2800, itMajor: true, url: "https://www.gxxshxy.edu.cn/info/1201/26441.htm", majors: ["计算机科学与技术", "软件工程", "网络工程"], note: "民大独立学院，51大类对口约460人，20000元/年" },
    { name: "南宁师范大学师园学院", city: "南宁", tier: "民办本科", plan26: 1500, plan25: 1000, itMajor: true, url: "https://www.gxsy.edu.cn/Item/10100.aspx", majors: ["计算机科学与技术"], note: "南师独立学院，51大类对口100人，15000元/年" },
    { name: "柳州工学院", city: "柳州", tier: "民办本科", plan26: 725, plan25: 725, itMajor: true, url: "https://www.lzhit.edu.cn/xxkxygcxy2026/zyjs/dzxxgc.htm", majors: ["电子信息工程"], note: "原鹿山学院，51大类对口65人，22500元/年" },
    { name: "桂林学院", city: "桂林", tier: "民办本科", plan26: 500, plan25: 1500, itMajor: true, url: "http://www.glc.edu.cn/xgx/xygk/zyjs.htm", majors: ["软件工程", "数据科学与大数据技术"], note: "原漓江学院，51大类对口100人，19000元/年" },
  ];

  /* 2026 专业级详情（从广西招考院 PDF 逐专业抄录，单位：人；学费元/学年） */
  const MAJOR_DETAIL = {
    "桂林电子科技大学": [
      { name: "电子信息科学与技术", plan: 186, fee: 7500, campus: "本校区(金鸡路1号)", category: "电子信息类·51大类", note: "两年制，不招色盲" },
      { name: "电信工程及管理", plan: 138, fee: 7500, campus: "本校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "人工智能", plan: 138, fee: 6000, campus: "本校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "机器人工程", plan: 138, fee: 6000, campus: "本校区", category: "自动化类·46装备制造", note: "两年制" },
      { name: "网络工程", plan: 216, fee: 7500, campus: "本校区", category: "计算机类·51大类", note: "两年制，名额最多" },
      { name: "数据科学与大数据技术", plan: 138, fee: 6000, campus: "本校区", category: "计算机类·51大类", note: "两年制" },
      { name: "工业设计", plan: 62, fee: 7500, campus: "本校区", category: "机械类·44/46大类", note: "两年制，含土木建筑+装备制造两个方向" },
      { name: "物流管理", plan: 234, fee: 7000, campus: "本校区", category: "物流管理与工程类·53大类", note: "两年制" },
      { name: "公共艺术", plan: 45, fee: 12000, campus: "本校区", category: "设计学类·55文化艺术", note: "两年制，不招色盲" },
      { name: "工艺美术", plan: 45, fee: 12000, campus: "本校区", category: "设计学类·55文化艺术", note: "两年制，不招色盲" },
      { name: "数字媒体艺术", plan: 60, fee: 12000, campus: "本校区", category: "设计学类·55文化艺术", note: "两年制，不招色盲" },
    ],
    "桂林理工大学": [
      { name: "智能制造工程", plan: 247, fee: 6000, campus: "南宁分校(扶绥空港大道21号)", category: "机械类·46装备制造", note: "两年制" },
      { name: "数据科学与大数据技术", plan: 137, fee: 10000, campus: "南宁分校", category: "计算机类·51大类", note: "两年制，学费高于其他公办" },
      { name: "土木、水利与交通工程", plan: 146, fee: 6000, campus: "南宁分校", category: "土木类·44土木建筑", note: "两年制" },
      { name: "地理空间信息工程", plan: 37, fee: 6000, campus: "南宁分校", category: "测绘类·44土木建筑", note: "两年制" },
      { name: "资源循环科学与工程", plan: 73, fee: 6000, campus: "南宁分校", category: "化工与制药类·47生物化工", note: "两年制" },
      { name: "财务管理", plan: 183, fee: 6000, campus: "南宁分校", category: "工商管理类·53财经商贸", note: "两年制" },
      { name: "会展经济与管理", plan: 91, fee: 6000, campus: "南宁分校", category: "旅游管理类·54旅游(文科)", note: "两年制" },
    ],
    "广西科技师范学院": [
      { name: "电子信息工程", plan: 91, fee: 4600, campus: "来宾校区(铁北大道966号)", category: "电子信息类·51大类", note: "两年制" },
      { name: "计算机科学与技术", plan: 140, fee: 4600, campus: "来宾校区", category: "计算机类·51大类", note: "两年制" },
      { name: "软件工程", plan: 141, fee: 4600, campus: "来宾校区", category: "计算机类·51大类", note: "两年制" },
      { name: "物联网工程", plan: 191, fee: 4600, campus: "来宾校区", category: "计算机类·51大类", note: "两年制，名额多" },
      { name: "数据科学与大数据技术", plan: 192, fee: 4600, campus: "来宾校区", category: "计算机类·51大类", note: "两年制，名额最多" },
      { name: "电气工程及其自动化", plan: 116, fee: 4600, campus: "来宾校区", category: "电气类·43/46大类", note: "两年制，含多个大类方向" },
      { name: "学前教育", plan: 187, fee: 4200, campus: "来宾校区", category: "教育学类·57教育体育", note: "两年制，文/理科均招" },
      { name: "小学教育", plan: 41, fee: 4200, campus: "来宾校区", category: "教育学类·57教育体育", note: "两年制" },
      { name: "英语", plan: 108, fee: 4200, campus: "来宾校区", category: "外国语言文学类·57大类", note: "两年制" },
      { name: "商务英语", plan: 108, fee: 4200, campus: "来宾校区", category: "外国语言文学类·57大类", note: "两年制" },
      { name: "网络与新媒体", plan: 60, fee: 4200, campus: "来宾校区", category: "新闻传播学类·56大类", note: "两年制" },
      { name: "应用化学", plan: 91, fee: 4600, campus: "来宾校区", category: "化学类·42资源环境", note: "两年制，不招色盲色弱" },
    ],
    "广西财经学院": [
      { name: "人工智能", plan: 120, fee: 4600, campus: "明秀校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "计算机科学与技术", plan: 394, fee: 4600, campus: "明秀校区", category: "计算机类·51大类", note: "两年制，名额最多" },
      { name: "数字媒体技术", plan: 60, fee: 4600, campus: "明秀校区", category: "计算机类·51大类", note: "两年制" },
      { name: "数据科学与大数据技术", plan: 110, fee: 4600, campus: "明秀校区", category: "计算机类·51大类", note: "两年制" },
      { name: "税收学", plan: 180, fee: 4600, campus: "相思湖校区", category: "财政学类·53大类", note: "两年制" },
      { name: "金融学", plan: 295, fee: 4600, campus: "相思湖校区", category: "金融学类·53大类", note: "两年制" },
      { name: "保险学", plan: 165, fee: 4600, campus: "相思湖校区", category: "金融学类·53大类", note: "两年制" },
      { name: "投资学", plan: 180, fee: 4600, campus: "相思湖校区", category: "金融学类·53大类", note: "两年制" },
      { name: "国际经济与贸易", plan: 215, fee: 4600, campus: "相思湖校区", category: "经济与贸易类·53大类", note: "两年制" },
      { name: "商务英语", plan: 280, fee: 6999, campus: "明秀校区", category: "外国语言文学类·57大类", note: "两年制" },
      { name: "会计学", plan: 620, fee: 4600, campus: "明秀校区", category: "工商管理类·53大类", note: "两年制，全校名额最多" },
      { name: "财务管理", plan: 300, fee: 4600, campus: "明秀校区", category: "工商管理类·53大类", note: "两年制" },
      { name: "国际商务", plan: 240, fee: 4600, campus: "相思湖校区", category: "工商管理类·53大类", note: "两年制" },
      { name: "市场营销", plan: 220, fee: 4600, campus: "相思湖校区", category: "工商管理类·53大类", note: "两年制" },
      { name: "劳动与社会保障", plan: 165, fee: 4600, campus: "相思湖校区", category: "公共管理类·59大类", note: "两年制" },
      { name: "土地资源管理", plan: 120, fee: 4600, campus: "相思湖校区", category: "公共管理类·59大类", note: "两年制" },
      { name: "物流管理", plan: 300, fee: 4600, campus: "相思湖校区", category: "物流管理与工程类·53大类", note: "两年制" },
      { name: "电子商务", plan: 228, fee: 4600, campus: "明秀校区", category: "电子商务类·53大类", note: "两年制" },
    ],
    "北部湾大学": [
      { name: "电子信息工程", plan: 85, fee: 4600, campus: "钦州滨海校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "人工智能", plan: 100, fee: 4600, campus: "钦州滨海校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "计算机科学与技术", plan: 95, fee: 4600, campus: "钦州滨海校区", category: "计算机类·51大类", note: "两年制，不招色盲色弱" },
      { name: "物联网工程", plan: 50, fee: 4600, campus: "钦州滨海校区", category: "计算机类·51大类", note: "两年制" },
      { name: "自动化", plan: 50, fee: 4600, campus: "钦州滨海校区", category: "自动化类·46大类", note: "两年制" },
      { name: "机械设计制造及其自动化", plan: 52, fee: 4600, campus: "钦州滨海校区", category: "机械类·46大类", note: "两年制" },
      { name: "港口航道与海岸工程", plan: 90, fee: 4600, campus: "钦州滨海校区", category: "水利类·45水利", note: "两年制" },
      { name: "测绘工程", plan: 75, fee: 4600, campus: "钦州滨海校区", category: "测绘类·44土木建筑", note: "两年制" },
      { name: "化学工程与工艺", plan: 80, fee: 4600, campus: "钦州滨海校区", category: "化工与制药类·47生物化工", note: "两年制，不招色盲色弱" },
      { name: "航海技术", plan: 30, fee: 4600, campus: "钦州滨海校区", category: "交通运输类·50大类", note: "两年制，要求身高1.60米以上，辨色正常" },
      { name: "水产养殖学", plan: 170, fee: 3800, campus: "钦州滨海校区", category: "水产类·41农林牧渔", note: "两年制，不招色盲色弱" },
      { name: "舞蹈表演", plan: 200, fee: 12000, campus: "钦州滨海校区", category: "音乐与舞蹈学类·55大类", note: "两年制" },
    ],
    "桂林航天工业学院": [
      { name: "电子信息工程", plan: 61, fee: 4600, campus: "桂林金鸡路2号", category: "电子信息类·51大类", note: "两年制" },
      { name: "通信工程", plan: 57, fee: 7500, campus: "桂林金鸡路2号", category: "电子信息类·51大类", note: "两年制，学费偏高" },
      { name: "软件工程", plan: 73, fee: 10000, campus: "桂林金鸡路2号", category: "计算机类·51大类", note: "两年制，IT方向但学费高" },
      { name: "数字媒体技术", plan: 75, fee: 4600, campus: "桂林金鸡路2号", category: "计算机类·51大类", note: "两年制" },
      { name: "自动化", plan: 62, fee: 4600, campus: "桂林金鸡路2号", category: "自动化类·46大类", note: "两年制" },
      { name: "机械电子工程", plan: 56, fee: 4600, campus: "桂林金鸡路2号", category: "机械类·44/46大类", note: "两年制" },
      { name: "汽车服务工程", plan: 61, fee: 7500, campus: "桂林金鸡路2号", category: "机械类·46大类", note: "两年制" },
      { name: "商务英语", plan: 80, fee: 4200, campus: "桂林金鸡路2号", category: "外国语言文学类·57大类", note: "两年制" },
      { name: "市场营销", plan: 80, fee: 4600, campus: "桂林金鸡路2号", category: "工商管理类·53大类", note: "两年制" },
      { name: "国际商务", plan: 80, fee: 4600, campus: "桂林金鸡路2号", category: "工商管理类·44/53大类", note: "两年制" },
      { name: "物流管理", plan: 80, fee: 4600, campus: "桂林金鸡路2号", category: "物流管理与工程类·53大类", note: "两年制" },
      { name: "酒店管理", plan: 80, fee: 4600, campus: "桂林金鸡路2号", category: "旅游管理类·54大类", note: "两年制，公共基础课须选语文" },
    ],
    "南宁职业技术大学": [
      { name: "软件工程技术", plan: 200, fee: 7500, campus: "相思湖校区", category: "计算机类·51大类", note: "职业本科两年制，51大类对口主力" },
      { name: "自动化技术与应用", plan: 50, fee: 7500, campus: "相思湖校区", category: "自动化类·46大类", note: "职业本科两年制" },
      { name: "建筑装饰工程", plan: 47, fee: 7500, campus: "相思湖校区", category: "建筑设计类·44大类", note: "职业本科两年制，无色盲色弱" },
      { name: "建筑工程", plan: 57, fee: 7500, campus: "相思湖校区", category: "土建施工类·44大类", note: "职业本科两年制" },
      { name: "现代物流管理", plan: 160, fee: 6500, campus: "相思湖校区", category: "物流类·53大类", note: "职业本科两年制" },
    ],
    "柳州职业技术大学": [
      { name: "工业互联网技术", plan: 50, fee: 7494, campus: "柳州官塘校区(社湾路28号)", category: "计算机类·51大类", note: "职业本科两年制" },
      { name: "装备智能化技术", plan: 50, fee: 7494, campus: "官塘校区", category: "机电设备类·46大类", note: "职业本科两年制" },
      { name: "机械电子工程技术", plan: 50, fee: 7494, campus: "官塘校区", category: "自动化类·46大类", note: "职业本科两年制" },
      { name: "汽车工程技术", plan: 50, fee: 7494, campus: "官塘校区", category: "汽车制造类·46大类", note: "职业本科两年制" },
      { name: "现代物流管理", plan: 50, fee: 7477, campus: "官塘校区", category: "物流类·53大类", note: "职业本科两年制" },
    ],
    "广西民族师范学院": [
      { name: "电子信息工程", plan: 77, fee: 4600, campus: "崇左校区(佛子路23号)", category: "电子信息类·51大类", note: "两年制" },
      { name: "通信工程", plan: 34, fee: 4600, campus: "崇左校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "计算机科学与技术", plan: 80, fee: 4600, campus: "崇左校区", category: "计算机类·51大类", note: "两年制" },
      { name: "学前教育", plan: 96, fee: 4200, campus: "崇左校区", category: "教育学类·57大类(文科)", note: "两年制" },
      { name: "小学教育", plan: 92, fee: 4200, campus: "崇左校区", category: "教育学类·57大类(文科)", note: "两年制" },
      { name: "汉语言文学", plan: 86, fee: 4200, campus: "崇左校区", category: "中国语言文学类·57大类(文科)", note: "两年制" },
      { name: "秘书学", plan: 92, fee: 4200, campus: "崇左校区", category: "中国语言文学类·59大类", note: "两年制" },
      { name: "英语", plan: 44, fee: 4200, campus: "崇左校区", category: "外国语言文学类·57大类(文科)", note: "两年制" },
      { name: "越南语", plan: 44, fee: 4200, campus: "崇左校区", category: "外国语言文学类·57大类(文科)", note: "两年制" },
      { name: "网络与新媒体", plan: 41, fee: 4200, campus: "崇左校区", category: "新闻传播学类·56大类", note: "两年制" },
    ],
    "百色学院": [
      { name: "数据科学与大数据技术", plan: 50, fee: 4600, campus: "东合校区", category: "计算机类·51大类", note: "两年制，2026扩招明显" },
      { name: "国际经济与贸易", plan: 200, fee: 4600, campus: "澄碧校区", category: "经济与贸易类·53大类", note: "两年制" },
      { name: "学前教育", plan: 100, fee: 4200, campus: "澄碧校区", category: "教育学类·57大类(文科)", note: "两年制" },
      { name: "小学教育", plan: 90, fee: 4200, campus: "澄碧校区", category: "教育学类·57大类(文科)", note: "两年制" },
      { name: "体育教育", plan: 50, fee: 4200, campus: "澄碧校区", category: "体育学类·57大类(文科)", note: "两年制，需加试" },
      { name: "市场营销", plan: 290, fee: 4600, campus: "澄碧校区", category: "工商管理类·53大类", note: "两年制" },
      { name: "财务管理", plan: 295, fee: 4600, campus: "澄碧校区", category: "工商管理类·53大类", note: "两年制" },
      { name: "电子商务", plan: 176, fee: 4600, campus: "澄碧校区", category: "电子商务类·53大类", note: "两年制" },
    ],
    "梧州学院": [
      { name: "电子信息工程", plan: 40, fee: 4593, campus: "本校(富民三路82号)", category: "电子信息类·51大类", note: "两年制" },
      { name: "通信工程", plan: 40, fee: 4593, campus: "本校", category: "电子信息类·51大类", note: "两年制" },
      { name: "金融科技", plan: 25, fee: 4600, campus: "本校", category: "金融学类·53大类", note: "两年制" },
      { name: "汉语言文学", plan: 55, fee: 4200, campus: "本校", category: "中国语言文学类·57大类(文科)", note: "两年制" },
      { name: "商务英语", plan: 100, fee: 4195, campus: "本校", category: "外国语言文学类·57大类(文科)", note: "两年制" },
      { name: "机械设计制造及其自动化", plan: 55, fee: 4593, campus: "本校", category: "机械类·46大类", note: "两年制" },
      { name: "机械电子工程", plan: 25, fee: 4593, campus: "本校", category: "机械类·46大类", note: "两年制" },
      { name: "环境设计", plan: 30, fee: 10800, campus: "本校", category: "设计学类·55大类", note: "两年制，不招色盲色弱" },
    ],
    "河池学院": [
      { name: "计算机科学与技术", plan: 67, fee: 4600, campus: "龙江校区(宜州)", category: "计算机类·51大类", note: "两年制，不招色盲" },
      { name: "电气工程及其自动化", plan: 34, fee: 4600, campus: "龙江校区", category: "电气类·43/46大类", note: "两年制" },
      { name: "应用统计学", plan: 90, fee: 4600, campus: "龙江校区", category: "统计学类·53大类", note: "两年制" },
      { name: "社会工作", plan: 49, fee: 4200, campus: "金山湖校区", category: "社会学类·59大类", note: "两年制" },
      { name: "学前教育", plan: 40, fee: 4200, campus: "龙江校区", category: "教育学类·57大类(文科)", note: "两年制，不招色盲色弱" },
      { name: "小学教育", plan: 32, fee: 4200, campus: "龙江校区", category: "教育学类·57大类", note: "两年制，文/理科均招" },
      { name: "汉语言文学", plan: 36, fee: 4200, campus: "龙江校区", category: "中国语言文学类·57大类(文科)", note: "两年制" },
      { name: "英语", plan: 41, fee: 4200, campus: "金山湖校区", category: "外国语言文学类·57大类(文科)", note: "两年制" },
      { name: "环境设计", plan: 41, fee: 12000, campus: "龙江校区", category: "设计学类·55大类", note: "两年制，不招色盲" },
    ],
    "广西民族大学": [
      { name: "计算机科学与技术", plan: 275, fee: 5520, campus: "武鸣校区", category: "计算机类·51大类", note: "两年制，名额多" },
      { name: "自动化", plan: 275, fee: 5520, campus: "武鸣校区", category: "自动化类·46大类", note: "两年制" },
      { name: "环境工程", plan: 100, fee: 5520, campus: "武鸣校区", category: "环境科学与工程类·42大类", note: "两年制，不招色盲色弱" },
      { name: "工商管理", plan: 150, fee: 5520, campus: "武鸣校区", category: "工商管理类·53大类", note: "两年制" },
      { name: "会计学", plan: 375, fee: 5520, campus: "武鸣校区", category: "工商管理类·53大类", note: "两年制" },
      { name: "物流管理", plan: 225, fee: 5520, campus: "武鸣校区", category: "物流管理与工程类·53大类", note: "两年制" },
      { name: "旅游管理", plan: 100, fee: 5520, campus: "武鸣校区", category: "旅游管理类·54大类(文科)", note: "两年制" },
      { name: "广播电视编导", plan: 150, fee: 12000, campus: "思源湖校区", category: "戏剧与影视学类·55大类", note: "两年制" },
      { name: "视觉传达设计", plan: 70, fee: 12000, campus: "思源湖校区", category: "设计学类·55大类", note: "两年制，不招色盲" },
      { name: "环境设计", plan: 70, fee: 12000, campus: "思源湖校区", category: "设计学类·55大类", note: "两年制，不招色盲" },
      { name: "体育教育", plan: 120, fee: 5040, campus: "思源湖校区", category: "体育学类·57大类(文科)", note: "两年制" },
    ],
    "南宁师范大学": [
      { name: "自动化", plan: 47, fee: 7499, campus: "武鸣校区", category: "自动化类·46大类", note: "两年制" },
      { name: "测绘工程", plan: 37, fee: 4595, campus: "武鸣校区", category: "测绘类·44土木建筑", note: "两年制" },
      { name: "学前教育", plan: 26, fee: 4195, campus: "五合校区", category: "教育学类·57大类(文科)", note: "两年制，不招色盲色弱" },
      { name: "小学教育", plan: 37, fee: 4189, campus: "五合校区", category: "教育学类·57大类(文科)", note: "两年制" },
      { name: "汉语言文学", plan: 53, fee: 4191, campus: "五合校区", category: "中国语言文学类·57大类(文科)", note: "两年制" },
      { name: "汉语国际教育", plan: 47, fee: 4195, campus: "明秀校区", category: "中国语言文学类·57大类(文科)", note: "两年制" },
      { name: "商务英语", plan: 36, fee: 6999, campus: "武鸣校区", category: "外国语言文学类·57大类(文科)", note: "两年制" },
      { name: "新闻学", plan: 47, fee: 4195, campus: "五合校区", category: "新闻传播学类·56大类", note: "两年制" },
      { name: "广告学", plan: 47, fee: 4195, campus: "五合校区", category: "新闻传播学类·56大类", note: "两年制" },
      { name: "市场营销", plan: 58, fee: 4598, campus: "五合校区", category: "工商管理类·53大类", note: "两年制" },
      { name: "物流管理", plan: 58, fee: 4598, campus: "武鸣校区", category: "物流管理与工程类·53大类", note: "两年制" },
      { name: "旅游管理", plan: 45, fee: 4598, campus: "武鸣校区", category: "旅游管理类·54大类(文科)", note: "两年制" },
    ],
    "桂林信息科技学院": [
      { name: "计算机科学与技术", plan: 240, fee: 24500, campus: "桂林临桂校区", category: "计算机类·51大类", note: "两年制，民办IT主力" },
      { name: "电子信息工程", plan: 100, fee: 24500, campus: "临桂校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "电子信息科学与技术", plan: 40, fee: 24500, campus: "临桂校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "通信工程", plan: 30, fee: 24500, campus: "临桂校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "人工智能", plan: 50, fee: 24500, campus: "临桂校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "医学信息工程", plan: 20, fee: 24500, campus: "临桂校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "软件工程", plan: 60, fee: 24500, campus: "临桂校区", category: "计算机类·51大类", note: "两年制" },
      { name: "网络工程", plan: 50, fee: 24500, campus: "临桂校区", category: "计算机类·51大类", note: "两年制" },
      { name: "物联网工程", plan: 20, fee: 24500, campus: "临桂校区", category: "计算机类·51大类", note: "两年制" },
      { name: "虚拟现实技术", plan: 40, fee: 24500, campus: "临桂校区", category: "计算机类·51大类", note: "两年制" },
      { name: "数据科学与大数据技术", plan: 30, fee: 24500, campus: "临桂校区", category: "计算机类·51大类", note: "两年制" },
      { name: "电气工程及其自动化", plan: 780, fee: 24500, campus: "临桂校区", category: "电气类·44/46大类", note: "两年制，全校名额最多" },
      { name: "机械设计制造及其自动化", plan: 580, fee: 24500, campus: "临桂校区", category: "机械类·44/46大类", note: "两年制" },
      { name: "机械电子工程", plan: 300, fee: 24500, campus: "临桂校区", category: "机械类·44/46大类", note: "两年制" },
      { name: "智能制造工程", plan: 240, fee: 24500, campus: "临桂校区", category: "机械类·44/46大类", note: "两年制" },
      { name: "自动化", plan: 520, fee: 24500, campus: "临桂校区", category: "自动化类·44/46大类", note: "两年制" },
      { name: "机器人工程", plan: 140, fee: 24500, campus: "临桂校区", category: "自动化类·44/46大类", note: "两年制" },
    ],
    "南宁理工学院": [
      { name: "人工智能", plan: 100, fee: 24800, campus: "南宁/桂林校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "计算机科学与技术", plan: 80, fee: 24800, campus: "桂林校区", category: "计算机类·51大类", note: "两年制" },
      { name: "数据科学与大数据技术", plan: 100, fee: 24800, campus: "桂林校区", category: "计算机类·51大类", note: "两年制" },
      { name: "电气工程及其自动化", plan: 1280, fee: 24800, campus: "桂林校区", category: "电气类·43/44/45/46大类", note: "两年制，全校名额最多" },
      { name: "电子信息工程", plan: 50, fee: 24800, campus: "桂林校区", category: "电子信息类·51大类", note: "两年制" },
      { name: "机器人工程", plan: 205, fee: 24800, campus: "南宁/桂林校区", category: "自动化类·44/46大类", note: "两年制" },
      { name: "土木工程", plan: 400, fee: 24800, campus: "南宁/桂林校区", category: "土木类·44大类", note: "两年制" },
      { name: "工程管理", plan: 545, fee: 24800, campus: "桂林校区", category: "管理科学与工程类·44/50大类", note: "两年制" },
      { name: "工程造价", plan: 650, fee: 24800, campus: "桂林校区", category: "管理科学与工程类·44/50大类", note: "两年制" },
      { name: "汉语言文学", plan: 540, fee: 24800, campus: "南宁校区", category: "中国语言文学类·57大类(文科)", note: "两年制" },
      { name: "地理信息科学", plan: 400, fee: 24800, campus: "桂林校区", category: "地理科学类·42大类", note: "两年制" },
    ],
    "广西农业职业技术大学": [
      { name: "电子信息工程技术", plan: 69, fee: 7500, campus: "南宁本校(大学东路176号)", category: "电子信息类·51大类", note: "职业本科两年制" },
      { name: "计算机应用工程", plan: 69, fee: 7500, campus: "本校", category: "计算机类·51大类", note: "职业本科两年制" },
      { name: "网络工程技术", plan: 89, fee: 7500, campus: "本校", category: "计算机类·51大类", note: "职业本科两年制" },
      { name: "数字媒体技术", plan: 89, fee: 7500, campus: "本校", category: "计算机类·51大类", note: "职业本科两年制" },
      { name: "电气工程及自动化", plan: 168, fee: 7500, campus: "本校", category: "自动化类·46大类", note: "职业本科两年制" },
      { name: "智能控制技术", plan: 123, fee: 7500, campus: "本校", category: "自动化类·46大类", note: "职业本科两年制" },
      { name: "建筑工程", plan: 180, fee: 7500, campus: "本校", category: "土建施工类·44大类", note: "职业本科两年制" },
      { name: "园林景观工程", plan: 125, fee: 7500, campus: "本校", category: "建筑设计类·44大类", note: "职业本科两年制" },
      { name: "动物医学", plan: 131, fee: 7000, campus: "本校", category: "畜牧业类·41大类", note: "职业本科两年制" },
      { name: "作物生产与品质改良", plan: 83, fee: 7000, campus: "本校", category: "农业类·41农林牧渔", note: "职业本科两年制" },
    ],
  };

  function viewSchools() {
    setTitle("院校查询", true);
    const kw = (state.schoolQ || "").trim().toLowerCase();
    const cityFilter = state.schoolCity || "all";
    const trendFilter = state.schoolTrend || "all";
    const pubFilter = state.schoolPub || "all";
    const cities = ["all", ...Array.from(new Set(SCHOOLS_DATA.map((s) => s.city)))];

    let list = SCHOOLS_DATA.slice();
    if (cityFilter !== "all") list = list.filter((s) => s.city === cityFilter);
    if (pubFilter === "公") list = list.filter((s) => s.tier.indexOf("公办") >= 0);
    if (pubFilter === "民") list = list.filter((s) => s.tier.indexOf("民办") >= 0);
    if (trendFilter === "up") list = list.filter((s) => s.plan25 > 0 && s.plan26 > s.plan25);
    if (trendFilter === "down") list = list.filter((s) => s.plan25 > 0 && s.plan26 < s.plan25);
    if (trendFilter === "new") list = list.filter((s) => s.plan25 === 0);
    if (kw) list = list.filter((s) => s.name.toLowerCase().includes(kw) || s.majors.join(" ").toLowerCase().includes(kw) || s.city.toLowerCase().includes(kw));

    // 真正的51大类对口名额：从 note 里解析"51大类对口约XXX人"求和（plan26 是学校全部专业总数，不能直接用）
    const total51 = SCHOOLS_DATA.reduce((a, s) => {
      const m = (s.note || "").match(/51大类对口约?([\d.]+)人/);
      return a + (m ? parseFloat(m[1]) : 0);
    }, 0);
    // 年份选择：点趋势卡切换
    const selYear = state.schoolYear || "2026";
    // 各年份统计数据
    const schools25 = SCHOOLS_DATA.filter((s) => s.plan25 > 0);
    const yearStats = {
      "2026": { count: SCHOOLS_DATA.length, gong: SCHOOLS_DATA.filter(s => s.tier.indexOf("公办")>=0).length, plan: total51, planLabel: "电子信息类计划" },
      "2025": { count: 21, gong: 12, plan: 7170, planLabel: "电子信息类计划" },
      "2024": { count: 22, gong: 15, plan: null, planLabel: "人数暂未汇总" }
    };
    const ys = yearStats[selYear] || yearStats["2026"];
    const cntOf = (c) => c === "all" ? SCHOOLS_DATA.length : SCHOOLS_DATA.filter((s) => s.city === c).length;
    const maxT = Math.max(...SCHOOLS_TREND.map((t) => parseFloat(t.total)));

    const deltaOf = (s) => {
      if (s.plan25 === 0) return { cls: "new", txt: "🆕 新增" };
      const d = s.plan26 - s.plan25;
      if (d > 0) return { cls: "up", txt: "+" + d + " 扩招" };
      if (d < 0) return { cls: "down", txt: "-" + (-d) + " 缩招" };
      return { cls: "flat", txt: "持平" };
    };
    const parseNote = (n) => {
      const cntM = (n || "").match(/51大类对口约?(\d+(?:\.\d+)?)人/);
      // 学费正则：必须匹配多位数字（6000-7500/5520/4600），旧版 \d[\,]* 只匹配单数字会误抓到 "0元/年"
      const feeM = (n || "").match(/(\d[\d,]*(?:\s*-\s*\d[\d,]*)?\s*元\/年)/);
      const rest = (n || "").replace(/51大类对口约?[\d.]+人/, "").replace(/\d[\d,]*(?:\s*-\s*\d[\d,]*)?\s*元\/年/, "").replace(/^[，,、。\s]+/, "").replace(/[，,、。\s]+$/, "");
      return { cnt: cntM ? cntM[1] : null, fee: feeM ? feeM[1].replace(/\s+/g, "") : null, frags: rest.split(/[，,、。;；]+/).map((x) => x.trim()).filter(Boolean) };
    };
    const findDetail = (schoolName, majorName) => {
      const arr = MAJOR_DETAIL[schoolName] || [];
      return arr.find((d) => d.name === majorName || majorName.indexOf(d.name) >= 0 || d.name.indexOf(majorName) >= 0) || null;
    };

    const seg = (key, cur, opts) => opts.map((o) =>
      `<button type="button" class="${cur === o.v ? "on" : ""}" data-act="schools-filter" data-f="${key}" data-v="${attr(o.v)}">${o.t}</button>`).join("");

    const cardsHtml = list.length ? list.map((s) => {
      const d = deltaOf(s), pn = parseNote(s.note);
      const isGong = s.tier.indexOf("公办") >= 0;
      const open = (state.schoolMajor && state.schoolMajor.school === s.name) ? state.schoolMajor.major : null;

      const chips = s.majors.map((m) =>
        `<button type="button" class="major-chip ${open === m ? "on" : ""}" data-act="school-major" data-school="${attr(s.name)}" data-major="${attr(m)}">${esc(m)}<span class="ext">▾</span></button>`).join("");

      let detailHtml = "";
      if (open) {
        const dm = findDetail(s.name, open);
        const offHref = (s.majorUrls && s.majorUrls[open]) || s.url || "#";
        if (dm) {
          detailHtml = `<div class="major-detail">
            <div class="md-head">${esc(dm.name)}<span class="md-plan">招 ${dm.plan} 人</span></div>
            <div class="md-grid">
              <div>💰 学费：<b>${dm.fee}</b> 元/学年</div>
              <div>📚 类别：${esc(dm.category)}</div>
              <div class="full">📍 校区：${esc(dm.campus)}</div>
              <div class="full muted">📝 ${esc(dm.note || "")}</div>
            </div>
            <div class="md-actions">
              <button type="button" class="btn-primary" data-act="school-goto" data-href="${attr(offHref)}" data-label="${attr(s.name)}">🏫 前往该专业官网核对 ↗</button>
              <button type="button" class="btn-ghost" data-act="school-goto" data-href="https://www.gxeea.cn/view/content_1215_32740.htm" data-label="广西招生考试院">📄 招考院2026计划PDF ↗</button>
            </div>
          </div>`;
        } else {
          detailHtml = `<div class="major-detail">
            <div class="md-head">${esc(open)}</div>
            <div class="muted" style="margin-top:6px">该专业暂无逐专业招生数/学费明细，请到学校招生网核对官方计划。</div>
            <div class="md-actions">
              <button type="button" class="btn-primary" data-act="school-goto" data-href="${attr(offHref)}" data-label="${attr(s.name)}">🏫 前往学校招生网核对 ↗</button>
            </div>
          </div>`;
        }
      }

      return `<div class="card school-card">
        <div class="sc-head">
          <span class="sc-name">${esc(s.name)}</span>
          <span class="badge ${isGong ? "gong" : "min"}">${esc(s.tier)}</span>
          <span class="badge it">💻 51大类对口</span>
          <span class="badge city">📍 ${esc(s.city)}</span>
        </div>
        <div class="sc-main">
          <div class="sc-plan">${s.plan26}<small> 人（2026）</small></div>
          <div class="sc-delta ${d.cls}">${d.txt}<span class="vs">较2025年</span></div>
        </div>
        <div class="major-box">
          <div class="major-label">招生专业（点 chip 看该专业详情）：</div>
          <div class="major-chips">${chips}</div>
          ${detailHtml}
          ${s.urlDead ? `<div class="dead-warn">⚠️ ${esc(s.urlDead)}</div>` : ""}
        </div>
        <div>
          ${s.url ? `<button type="button" class="btn-ghost" data-act="school-goto" data-href="${attr(s.url)}" data-label="${attr(s.name)}">🏫 官网 ↗</button>` : ""}
        </div>
        <div class="sc-foot">
          ${pn.cnt ? `<span class="tag-note cnt">🎯 51大类对口约${pn.cnt}人</span>` : ""}
          ${pn.fee ? `<span class="tag-note fee">💰 学费 ${pn.fee}</span>` : ""}
          ${pn.frags.map((f) => `<span class="tag-note">${esc(f)}</span>`).join("")}
        </div>
      </div>`;
    }).join("") : '<div class="empty-state">😕 没有匹配的院校，换个城市 / 关键词试试</div>';

    return `
      <div class="schools-v2">
        <div class="card">
          <input class="search-box" id="schoolSearch" type="search" placeholder="搜院校 / 专业 / 城市" value="${attr(state.schoolQ || "")}" autocomplete="off" />
        </div>
        <div class="card">
          <div class="section-title">改革三年招生趋势（全大类总数）· 点选切换年份</div>
          <div class="trend-grid">
            ${SCHOOLS_TREND.map((t) => `<div class="trend-cell ${t.year === selYear ? "active" : ""}" data-act="school-year" data-v="${t.year}">
              <div class="trend-year">${t.year}</div>
              <div class="trend-label">${t.label}</div>
              <div class="trend-num">${t.total}</div>
              <div class="trend-note">${t.note}</div>
            </div>`).join("")}
          </div>
          <div class="source-line">数据来源：广西招生考试院，更新于 2026-05</div>
        </div>
        <div class="card stats">
          <div class="stat-box"><div class="stat-num">${ys.count ?? "—"}<small> ${ys.count ? "所" : ""}</small></div><div class="stat-label">${selYear === "2024" ? "院校数据" : "可报院校"}</div></div>
          <div class="stat-box"><div class="stat-num">${ys.gong ?? "—"}<small> ${ys.gong ? "所" : ""}</small></div><div class="stat-label">公办院校</div></div>
          <div class="stat-box"><div class="stat-num">${ys.plan ?? "—"}<small> ${ys.plan ? " 人" : ""}</small></div><div class="stat-label">${ys.planLabel}</div></div>
        </div>
        <div class="layout">
          <aside class="filter-panel">
            <div class="card">
              <div class="section-title">📍 城市</div>
              <div class="chip-row">
                ${cities.map((c) => `<button type="button" class="chip ${cityFilter === c ? "on" : ""}" data-act="school-city" data-v="${attr(c)}">${c === "all" ? "全部城市" : esc(c)}<span class="cnt">${cntOf(c)}</span></button>`).join("")}
              </div>
              <div class="section-title" style="margin-top:12px">📊 扩招 / 缩招</div>
              <div class="seg">${seg("schoolTrend", trendFilter, [{v:"all",t:"全部"},{v:"up",t:"↑扩招"},{v:"down",t:"↓缩招"},{v:"new",t:"新增"}])}</div>
              <div class="section-title" style="margin-top:12px">🏛️ 公办 / 民办</div>
              <div class="seg">${seg("schoolPub", pubFilter, [{v:"all",t:"全部"},{v:"公",t:"公办"},{v:"民",t:"民办"}])}</div>
            </div>
            <div class="card">
              <div class="section-title">ℹ️ 数据来源说明</div>
              <div class="muted">数据为广西招生考试院 2026 年专升本招生计划（仅列 24 所面向「51 电子与信息大类」招生的院校，51大类对口名额合计约 ${total51} 人；每校卡片上的专业均为 51 大类可报）。2024=5.2万、2025=5.31万为历年全大类总数。扩招/缩招按各校全部专业 2026 计划数对比 2025 计划数计算。2027 年招生计划与分数线以当年公布为准。</div>
            </div>
          </aside>
          <section class="school-list">
            ${cardsHtml}
            <div class="feedback-line">数据仅供参考，如有误请 <a href="https://github.com/blueevening/gxzsb-2027/issues" target="_blank" rel="noopener">点此反馈</a></div>
          </section>
        </div>
      </div>`;
  }

  function viewLogin() {
    setTitle("登录", false);
    var mode = state.loginMode || "login";
    return `
      <div class="login-wrap">
        <div class="login-hero">
          <div class="logo">⚡</div>
          <div class="name">广西专升本练习</div>
          <div class="sub">登录后云端同步学习进度</div>
        </div>
        <div class="login-tabs" role="tablist">
          <button type="button" data-act="switch-login" data-mode="login" class="${mode==='login'?'is-on':''}" role="tab" aria-selected="${mode==='login'}">登录</button>
          <button type="button" data-act="switch-login" data-mode="register" class="${mode==='register'?'is-on':''}" role="tab" aria-selected="${mode==='register'}">注册</button>
        </div>
        <form class="card" style="padding:24px" onsubmit="var b=this.querySelector('[data-act^=do-]');if(b)b.click();return false">
          <div class="login-field">
            <label for="loginEmail">邮箱</label>
            <input id="loginEmail" type="email" placeholder="your@email.com" autocomplete="email" />
          </div>
          <div class="login-field">
            <label for="loginPwd">密码</label>
            <div class="pwd-wrap">
              <input id="loginPwd" type="password" placeholder="至少6位" autocomplete="${mode==='register'?'new-password':'current-password'}" />
              <button type="button" class="pwd-toggle" data-act="toggle-pwd" data-target="loginPwd" aria-label="显示密码">显示</button>
            </div>
          </div>
          ${mode==='register'?`
          <div class="login-field">
            <label for="loginPwd2">确认密码</label>
            <div class="pwd-wrap">
              <input id="loginPwd2" type="password" placeholder="再输入一次密码" autocomplete="new-password" />
              <button type="button" class="pwd-toggle" data-act="toggle-pwd" data-target="loginPwd2" aria-label="显示密码">显示</button>
            </div>
          </div>`:''}
          <button type="submit" class="login-submit" data-act="${mode==='login'?'do-login':'do-register'}">${mode==='login'?'登录':'注册'}</button>
          <div id="loginMsg" class="login-msg"></div>
        </form>
        <button type="button" class="login-guest" data-act="guest">免登录进入，先逛逛</button>
        <div class="login-guest-tip">进度保存在本机，之后可在「我的」页面登录并云端同步</div>
      </div>
    `;
  }

  // 云同步状态卡片（登录用户可见；游客提示数据仅存本机）
  function syncStatusHtml() {
    const isGuest = !activeUser();
    const hasQueue = !!load("gxzsb.syncQueue", null);
    if (isGuest) {
      return '<div class="card sync-card sync-guest" style="margin-bottom:12px"><span class="sync-dot">👤</span>' +
        '<span class="sync-msg">游客模式：进度只保存在本机，登录后可云端同步</span>' +
        '<button class="btn btn-ghost btn-sm" data-nav="login" type="button" style="white-space:nowrap">去登录同步</button></div>';
    }
    let ico, cls, msg, extra = "";
    if (syncUI.status === "syncing") {
      ico = '<span class="sync-dot sync-spin">⟳</span>'; cls = "sync-syncing"; msg = "正在同步到云端…";
    } else if (syncUI.status === "ok") {
      ico = '<span class="sync-dot">✓</span>'; cls = "sync-ok";
      const t = new Date(syncUI.at);
      const hh = String(t.getHours()).padStart(2, "0"), mm = String(t.getMinutes()).padStart(2, "0");
      msg = "已同步到云端（" + hh + ":" + mm + "）";
    } else if (syncUI.status === "error" || hasQueue) {
      ico = '<span class="sync-dot">⚠</span>'; cls = "sync-err";
      msg = "同步失败，进度已暂存本地";
      extra = '<button class="btn btn-ghost btn-sm" data-act="sync-now" type="button">立即重试</button>';
    } else {
      ico = '<span class="sync-dot">☁️</span>'; cls = "sync-idle"; msg = "登录后学习进度自动云端同步";
    }
    return '<div class="card sync-card ' + cls + '" style="margin-bottom:12px">' + ico +
      '<span class="sync-msg">' + msg + '</span>' + extra + '</div>';
  }

  // 薄弱考点：按错题知识点统计错误次数，取前 3
  function buildWeakPoints() {
    var counts = {};
    Object.keys(state.wrong || {}).forEach(function (id) {
      var q = qById(id); var w = state.wrong[id];
      if (!q || !w || w.mastered) return;
      var kp = q.knowledgePoint || q.subject || "未分类";
      counts[kp] = (counts[kp] || 0) + (w.n || 1);
    });
    var arr = Object.keys(counts).map(function (k) { return { kp: k, n: counts[k] }; })
      .sort(function (a, b) { return b.n - a.n; }).slice(0, 3);
    if (!arr.length) return "";
    var html = '<div class="card" style="margin:12px 0"><div style="font-size:13px;font-weight:700;margin-bottom:4px">⚡ 你的薄弱考点 <span style="font-weight:400;color:var(--text-sub);font-size:11px">错最多的知识点，点进去专练</span></div>';
    arr.forEach(function (it) {
      html += '<button class="list-row" data-act="weak-practice" data-p="' + attr(it.kp) + '" type="button">' +
        '<span class="main"><span class="t">' + esc(it.kp) + '</span></span>' +
        '<span class="end" style="color:var(--error)">错 ' + it.n + ' 次 ›</span></button>';
    });
    html += '</div>';
    return html;
  }

  function buildWeekChart() {
    var days = [];
    for (var i = 6; i >= 0; i--) {
      var d = new Date(Date.now() - i * 86400000);
      days.push({ key: localDayKey(d), label: (d.getMonth() + 1) + "/" + d.getDate(), t: 0, c: 0 });
    }
    var map = {}; days.forEach(function (x) { map[x.key] = x; });
    (state.attempts || []).forEach(function (a) {
      if (!a || !a.at) return;
      var k = localDayKey(new Date(a.at));
      if (map[k]) { map[k].t++; if (a.correct) map[k].c++; }
    });
    var max = 1; days.forEach(function (x) { if (x.t > max) max = x.t; });
    var total = days.reduce(function (s, x) { return s + x.t; }, 0);
    /* 0 数据时不再画 7 条 2% 高的“发丝条”，那只是一块看不懂的空白；
       改成一句人话 + 一个直接去做题的入口 */
    if (!total) {
      return '<div class="card" style="margin-bottom:16px;padding:16px">' +
        '<div style="font-size:13px;font-weight:700;margin-bottom:10px">近 7 天做题</div>' +
        '<div style="display:flex;align-items:center;gap:12px">' +
        '<div style="width:40px;height:40px;border-radius:12px;background:var(--primary-soft);display:grid;place-items:center;font-size:19px;flex-shrink:0">📊</div>' +
        '<div style="flex:1;min-width:0">' +
        '<div style="font-size:14px;font-weight:600;color:var(--text)">还没有做题记录</div>' +
        '<div class="muted" style="font-size:12px;line-height:1.5">做完今日 30 题就会出趋势</div>' +
        '</div>' +
        '<button class="btn btn-primary btn-sm" data-act="daily" type="button">去做题</button>' +
        '</div></div>';
    }
    var bars = days.map(function (x) {
      var h = x.t ? Math.max(6, Math.round(x.t / max * 100)) : 2;
      var rate = x.t ? Math.round(x.c / x.t * 100) : null;
      return '<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:118px">' +
        '<div style="font-size:10px;color:var(--text-sub);margin-bottom:2px">' + (x.t ? x.t + '题·' + rate + '%' : "") + '</div>' +
        '<div style="width:70%;border-radius:4px 4px 0 0;background:var(--primary);opacity:' + (0.35 + 0.65 * x.t / max) + ';height:' + h + '%"></div>' +
        '<div style="font-size:10px;color:var(--text-sub);margin-top:3px">' + x.label + '</div></div>';
    }).join("");
    return '<div class="card" style="margin-bottom:16px"><div style="font-size:13px;font-weight:700;margin-bottom:10px">近 7 天做题</div>' +
      '<div style="display:flex;align-items:flex-end;gap:4px;height:118px">' + bars + '</div></div>';
  }

  function viewMe() {
    setTitle("我的", false);
    const total = state.attempts.length;
    const ok = state.attempts.filter((a) => a.correct).length;
    const acc = total ? Math.round((ok / total) * 100) : 0;
    var wbS = window.WORDS ? window.WORDS.getStats() : { mastered: 0, reviewing: 0, learning: 0, total: 3000 };
    const favN = Object.keys(state.fav || {}).filter((k) => state.fav[k]).length;
    const todayDone = todayDoneCount();
    const nick = load("gxzsb.nick", "专升本备考人");
    const meUser = activeUser();
    const meSub = meUser ? esc(meUser.email || "已登录，进度云端同步") : "游客模式 · 进度仅保存在本机";

    return `
      <div class="me-page">
      <div class="card me-hero" style="text-align:center;padding:20px 16px;margin-bottom:16px">
        <div class="me-avatar">${nick[0] || "学"}</div>
        <div style="font-size:16px;font-weight:bold">${esc(nick)}</div>
        <div class="muted" style="font-size:12px;margin-top:4px">${meSub}</div>
      </div>

      ${buildWeekChart()}
      ${syncStatusHtml()}

      <!-- P0-3：离线题库管理卡片 -->
      <div class="card" style="margin-bottom:16px;padding:16px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
          <span style="font-size:18px">📡</span>
          <strong style="font-size:14px">离线题库管理</strong>
          <span class="mono muted" style="font-size:11px;margin-left:auto" id="offlineCacheStat">检测中…</span>
        </div>
        <p class="muted" style="font-size:12px;margin:0 0 10px;line-height:1.6">缓存题库到本机后，没网也能正常刷题。已缓存资源由浏览器自动管理。</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-primary btn-sm" data-act="preload-offline" id="offlineBtn" type="button">一键缓存全部题库</button>
          <button class="btn btn-ghost btn-sm" data-act="clear-offline-cache" type="button">清除离线缓存</button>
        </div>
        <div class="muted" id="offlineBarTxt" style="font-size:12px;margin-top:8px"></div>
      </div>

      <div class="card" style="padding:14px;margin-bottom:16px">
        <button class="row-item" data-act="set-nick" type="button">
          <span class="ri-main"><span class="ri-label">修改昵称</span></span>
          <span class="ri-chevron">›</span>
        </button>
        <button class="row-item" data-act="export-all" type="button">
          <span class="ri-main"><span class="ri-label">导出数据备份</span></span>
          <span class="ri-chevron">›</span>
        </button>
        <button class="row-item" data-nav="resources" type="button">
          <span class="ri-main"><span class="ri-label">学习资料（C语言 / 计网 / 电工）</span></span>
          <span class="ri-chevron">›</span>
        </button>
        <button class="row-item" data-act="import" type="button">
          <span class="ri-main"><span class="ri-label">导入数据备份</span></span>
          <span class="ri-chevron">›</span>
        </button>
        <button class="row-item" data-act="theme" type="button">
          <span class="ri-main"><span class="ri-label">深色/浅色模式</span></span>
          <span class="ri-chevron">›</span>
        </button>
        <button class="row-item" data-act="toggle-auto-next" type="button">
          <span class="ri-main"><span class="ri-label">提交后自动下一题</span></span>
          <span class="ri-chevron">${state.autoNext ? "✅" : "○"}</span>
        </button>
        <div class="row-item" style="cursor:default">
          <span class="ri-main"><span class="ri-label">字号大小</span></span>
          <div style="display:flex;gap:4px">
            ${["sm","md","lg"].map(function(k){
              var on = (state.fontSize || "md") === k;
              return '<button class="chip' + (on ? " is-active" : "") + '" data-act="font-size" data-v="' + k + '" type="button">' + ({sm:"小",md:"中",lg:"大"})[k] + "</button>";
            }).join("")}
          </div>
        </div>
        ${meUser ? `
        <button class="row-item" data-act="logout" type="button">
          <span class="ri-main"><span class="ri-label">退出登录</span></span>
          <span class="ri-chevron">›</span>
        </button>` : `
        <button class="row-item" data-nav="login" type="button">
          <span class="ri-main"><span class="ri-label">登录 / 注册</span>
          <span class="muted" style="display:block;font-size:12px;margin-top:2px">登录后学习进度可云端同步、换设备不丢失</span></span>
          <span class="ri-chevron">›</span>
        </button>`}

        <div class="danger-group">
          <button class="row-item" data-act="reset-study" type="button">
            <span class="ri-main"><span class="ri-label">重置学习数据</span></span>
            <span class="ri-chevron">›</span>
          </button>
        </div>

        <div style="padding:12px 0 0;text-align:center;font-size:12px;color:var(--text-sub)">版本 v${window.V || "5.3.26"}</div>
      </div>
    `;
  }

  function highlight(html, kw) {
    if (!kw) return html;
    var re = new RegExp("(" + kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "gi");
    return html.replace(re, "<mark>$1</mark>");
  }
  function viewSearch() {
    setTitle("搜索", true);
    /* 搜索列表只放纯文字摘要：先把内联 SVG 剥成"〔图示〕"再截断，
       否则 slice 会把 <svg> 从中间切断，闭合标签丢掉后整段标签当文本漏出来 */
    const plainStem = (s) =>
      String(s == null ? "" : s)
        .replace(/<svg[\s\S]*?<\/svg>/gi, "〔图示〕")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]*>/g, "")
        .trim();
    const k = state.searchQ.trim().toLowerCase();
    const hits = k
      ? Q.filter((q) =>
          [q.stem, q.subject, q.knowledgePoint, q.chapter, q.answer].join(" ").toLowerCase().includes(k)
        ).slice(0, 30)
      : [];
    return `
      <input class="input" id="searchInput" placeholder="搜考点 / 题干 / 科目…" value="${attr(state.searchQ)}" />
      ${
        !k
          ? `<div class="empty">输入关键词开始搜索，例如「极限」「子网」「运放」</div>`
          : hits.length
          ? hits
              .map(
                (q) => `<button class="list-row" data-act="open-q" data-id="${attr(q.id)}" type="button">
                  <span class="dot" style="background:${subjOf(q.subject).color}"></span>
                  <span class="main">
                    <span class="t">${highlight(renderMath(plainStem(q.stem).slice(0, 80)), k)}</span>
                    <span class="s">${subjOf(q.subject).short} · ${esc(q.chapter || "")} · ${esc(q.difficultyLabel)}</span>
                  </span>
                  <span class="end">›</span>
                </button>`
              )
              .join("")
          : `<div class="empty">没有找到相关题目，试试其他关键词</div>`
      }
    `;
  }

  /* ========== render ========== */
function formulaFilter() {
    var el = document.getElementById("fq");
    if (!el) return;
    el.oninput = function () {
      var v = (el.value || "").toLowerCase();
      var only = !!state.formulaOnly;
      var items = document.querySelectorAll(".f-item");
      var n = 0;
      items.forEach(function (it) {
        var okText = !v || it.textContent.toLowerCase().indexOf(v) >= 0;
        var row = it.querySelector(".f-link-row");
        var hasLink = row && row.getAttribute("data-has-link") === "1";
        var ok = okText && (!only || hasLink);
        it.style.display = ok ? "" : "none";
        if (ok) n++;
      });
      var em = document.getElementById("fEmpty");
      if (em) em.classList.toggle("hidden", n > 0);
    };
    applyFormulaOnlyFilter();
  }


  function buildAiPrompt(q) {
    const ans = Array.isArray(q.answer) ? q.answer.join(" / ") : q.answer;
    return [
      "请作为专升本辅导老师，详细解析这道题（中文）：",
      "【科目】" + (q.subject || ""),
      "【考点】" + (q.knowledgePoint || ""),
      "【题干】" + (q.stem || "").replace(/frac\{([^}]+)\}\{([^}]+)\}/g, "($1)/($2)"),
      "【参考答案】" + String(ans).replace(/frac\{([^}]+)\}\{([^}]+)\}/g, "($1)/($2)"),
      "",
      "要求：1) 先说考什么；2) 给出完整推导/计算步骤；3) 说明其他选项为什么错；4) 给出 1 道同类型变式；5) 标出易错点。",
    ].join("\n");
  }
  function escKeep(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }
  /** 兼容 frac{...}{...} 与 \frac{...}{...} → 上下分式；并自动把 a/b 横排分数也变成上下分式 */
  function renderMath(expr) {
    return mathHtml(expr);
  }
  function fracSpan(num, den) {
    return '<span class="frac"><span class="num">' + mathHtml(num) + '</span><span class="den">' + mathHtml(den) + "</span></span>";
  }
  // 解析行渲染：先按换行拆段（防止整段塞进单个 step 挤成一坨），再把 ①②③ 拆成多行、②③ 缩进
  function fmtExpLine(l) {
    var text = String(l);
    if (text.indexOf("\n") >= 0) {
      return text.split("\n").filter(function (x) { return x.trim(); }).map(function (x) { return fmtExpLine(x); }).join("");
    }
    var parts = text.split(/(?=[①②③④⑤⑥⑦⑧⑨⑩])/).filter(function (p) { return p.trim(); });
    if (parts.length > 1) {
      return parts.map(function (p) {
        var isHead = /^【/.test(p);
        return '<p style="margin-left:' + (isHead ? '0' : '16px') + ';margin:4px 0">' + (isHead ? '<strong>' : '') + mathHtml(p) + (isHead ? '</strong>' : '') + '</p>';
      }).join("");
    }
    return '<p style="margin:4px 0">' + (/^【/.test(text) ? '<strong>' : '') + mathHtml(text) + (/^【/.test(text) ? '</strong>' : '') + '</p>';
  }

  /* SVG 安全提取：把 stem 中的 br 换行和 svg 图示提取为安全占位符，
     mathHtml 处理完文本后再还原；仅保留几何标签，剥离事件属性、script、style 等危险内容 */
  function sanitizeSvg(svgStr) {
    // 移除事件属性、script、style 标签和危险属性
    return svgStr
      .replace(/\son\w+\s*=\s*"[^"]*"/gi, "")
      .replace(/\son\w+\s*=\s*'[^']*'/gi, "")
      .replace(/\son\w+\s*=\s*[^\s>]+/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/\shref\s*=\s*"javascript:[^"]*"/gi, "");
  }
  function extractSafeHtml(raw) {
    var keep = [];
    // 提取 <br> / <br/> / <br />
    raw = raw.replace(/<br\s*\/?>/gi, function () {
      keep.push("<br>");
      return "@@SH" + (keep.length - 1) + "@@";
    });
    // 提取 <svg>...</svg>（非贪婪匹配）
    raw = raw.replace(/<svg[\s\S]*?<\/svg>/gi, function (m) {
      keep.push(sanitizeSvg(m));
      return "@@SH" + (keep.length - 1) + "@@";
    });
    return { text: raw, keep: keep };
  }
  function restoreSafeHtml(html, keep) {
    return html.replace(/@@SH(\d+)@@/g, function (m, idx) {
      return keep[parseInt(idx, 10)] || "";
    });
  }

  // 英语自然语言判定（渲染层保护，仅外层包裹，不改变任何判分/数据）：
  // 英语题干/选项/解析含密集英文功能词，不应走 mathHtml 的下标 _ / 上标 ^ / 横排分数 a/b 转换，
  // 否则填空占位 “________” 会跳过空格吞掉后续首字母（如 _a 被包成 <sub>a</sub>），造成字符变小、与下划线重叠。
  // 仅在“明确是英文自然语言且无数学公式强特征”时返回 true；数学/电工/计网文本保守走原 mathHtml 逻辑。
  function isEnglishNaturalText(raw) {
    const s = String(raw == null ? "" : raw);
    if (!s || s.length < 8) return false;
    // 数学公式强特征：交给原 mathHtml
    if (/\\frac|\\sqrt|\\sum|\\int|\\dfrac|\\times|\\div|\\pi|\\alpha|\\beta|\\gamma|\\theta|\\Delta|frac\{|\^\{|\_\{|\$[^$]{1,40}\$/.test(s)) return false;
    // 紧邻的上下标（x_i、e^(...)、_{...}）；英语填空占位 “________ and” 中 _ 后是空格，不会命中
    if (/[\^_][0-9{(A-Za-z]/.test(s)) return false;
    // 等式/数学运算符/Unicode 上标（高数、电工公式、C 赋值与自增）
    if (/[=×÷∥∑√≈≤≥≠∈→∫∂²³¹]/.test(s)) return false;
    // 含任何中文字符（解析/步骤/译文/中文选项）→ 交给原 mathHtml，保证公式排版零回归
    const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
    if (cjk > 0) return false;
    // 纯英文自然语言：至少 3 个长度≥3 的拉丁单词（排除 TCP/IP、Uoc 等短术语/变量）
    const words = s.match(/[A-Za-z]{3,}/g) || [];
    return words.length >= 3;
  }

  function mathHtml(expr) {
    let raw = String(expr == null ? "" : expr);
    // 先提取安全 HTML 片段（<br>、<svg>），避免被 escKeep 转义
    var safe = extractSafeHtml(raw);
    raw = safe.text;
    // 填空占位符外层保护：连续下划线（______）或“_ 后紧接空白/标点/结尾”是填空题横线，
    // 不是数学下标；先换成无下划线 token，避免内部 _ 解析跳过空白吞掉后续首字母（______ and → 末尾 _ 吞 a/t）。
    // 数学单下划线下标（x_i、R_1、∫_a、_{2}，_ 后紧邻字符）不匹配，仍走原转换；token 在出口精确还原。
    var blankStore = [];
    raw = raw.replace(/_{2,}|_(?=[\s.,;:!?。，；：、）)\]】]|$)/g, function (m) {
      blankStore.push(m);
      return "\u0001BLANK" + (blankStore.length - 1) + "\u0001";
    });
    function restoreBlanks(s) {
      return String(s).replace(/\u0001BLANK(\d+)\u0001/g, function (_, n) { return blankStore[parseInt(n, 10)]; });
    }
    // 英语自然语言快路径：只做 HTML 转义并还原安全片段，跳过下标/上标/分数转换（修复填空占位吞首字母）
    if (isEnglishNaturalText(raw)) {
      return restoreBlanks(restoreSafeHtml(escKeep(raw), safe.keep));
    }
    // 横排简单分数 a/b → frac{a}{b}，统一渲染成上下堆叠（分子上/分母下）
    // 快速路径：没有斜杠就跳过所有正则匹配，省性能（大部分英文/中文文本不含/）
    if (raw.indexOf("/") !== -1) {
      // 先保护IP地址（如 192.168.1.10/24），避免被误匹配成分数
      const ipPlaceholders = [];
      raw = raw.replace(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\/\d{1,2})\b/g, (m) => {
        ipPlaceholders.push(m);
        return `__IP_${ipPlaceholders.length - 1}__`;
      });
      raw = raw.replace(/(?<![a-zA-Z0-9.·×÷+\-^])(\([^()]*\)|[0-9]+(?:\.[0-9]+)?|[a-zA-Z]{1,2}\d?)\s*\/\s*(\([^()]*\)|[0-9]+(?:\.[0-9]+)?|[a-zA-Z]{1,2}\d?)(?![a-zA-Z])/g, "frac{$1}{$2}");
      // 恢复IP地址
      raw = raw.replace(/__IP_(\d+)__/g, (m, idx) => ipPlaceholders[parseInt(idx)]);
    }
    let i = 0;
    let out = "";
    while (i < raw.length) {
      const c0 = raw[i];
      let skip = 0;
      if (raw.startsWith("\\frac{", i)) skip = 6;
      else if (raw.startsWith("frac{", i)) skip = 5;
      if (skip) {
        i += skip;
        let depth = 1, num = "";
        while (i < raw.length && depth) {
          const ch = raw[i];
          if (ch === "{") depth++;
          else if (ch === "}") { depth--; if (!depth) { i++; break; } }
          if (depth) num += ch;
          i++;
        }
        if (raw[i] === "{") {
          i++;
          depth = 1;
          let den = "";
          while (i < raw.length && depth) {
            const ch = raw[i];
            if (ch === "{") depth++;
            else if (ch === "}") { depth--; if (!depth) { i++; break; } }
            if (depth) den += ch;
            i++;
          }
          out += fracSpan(num, den);
          continue;
        }
        out += escKeep(raw.slice(i - skip, i));
        continue;
      }
      // 上标 ^ / 下标 _：支持 ^{...}、_{...} 组（组内可含分式）与单字符 ^x、_n
      if (c0 === "^" || c0 === "_") {
        let j = i + 1;
        while (j < raw.length && /\s/.test(raw[j])) j++;
        let innerHtml = "";
        let consumed = false;
        if (raw[j] === "{") {
          j++;
          let depth = 1;
          let inner = "";
          while (j < raw.length && depth) {
            const ch = raw[j];
            if (ch === "{") depth++;
            else if (ch === "}") { depth--; if (!depth) { j++; break; } }
            if (depth) inner += ch;
            j++;
          }
          innerHtml = mathHtml(inner);
          consumed = true;
        } else if (j < raw.length && /[A-Za-z0-9=.,()\u4e00-\u9fff\u00b2\u00b3\u00b9\u2070-\u209f\u2080-\u2089]/.test(raw[j])) {
          innerHtml = mathHtml(raw[j]);
          j++;
          consumed = true;
        }
        if (consumed) {
          const tag = c0 === "^" ? "sup" : "sub";
          const cls = c0 === "^" ? "math-sup" : "math-sub";
          out += "<" + tag + ' class="' + cls + '">' + innerHtml + "</" + tag + ">";
          i = j;
          continue;
        }
      }
      out += escKeep(raw[i]);
      i++;
    }
    return restoreBlanks(restoreSafeHtml(autoFrac(out), safe.keep));
  }
  function autoFrac(html) {
    let s0 = String(html == null ? "" : html);
    const keep = [];
    s0 = s0.replace(/<span class="frac">[\s\S]*?<\/span><\/span>/g, function (m) {
      keep.push(m);
      return "@@KF" + (keep.length - 1) + "@@";
    });
    function isTok(ch) {
      if (/[A-Za-z0-9^.|]/.test(ch)) return true;
      if (ch) {
        const code = ch.charCodeAt(0);
        if (code > 127) {
          // 全角/CJK标点（逗号、分号、冒号等）作为分隔符，不算公式 token
          if ((code >= 0xff00 && code <= 0xffef) || (code >= 0x3000 && code <= 0x303f)) return false;
          return true;
        }
      }
      return false;
    }
    function rightEnd(s, i) {
      while (i < s.length && /\s/.test(s[i])) i++;
      if (s[i] === "(") {
        let d = 1, j = i + 1;
        while (j < s.length && d) {
          if (s[j] === "(") d++;
          else if (s[j] === ")") d--;
          j++;
        }
        return j;
      }
      let j = i;
      while (j < s.length && isTok(s[j])) {
        if (s[j] === "^" && s[j + 1] === "{") {
          let d = 1, k = j + 2;
          while (k < s.length && d) {
            if (s[k] === "{") d++;
            else if (s[k] === "}") d--;
            k++;
          }
          j = k;
        } else j++;
      }
      return j;
    }
    function leftStart(s, slash) {
      let i = slash - 1;
      while (i >= 0 && /\s/.test(s[i])) i--;
      if (i < 0) return -1;
      if (s[i] === ")") {
        let d = 1, k = i - 1;
        while (k >= 0 && d) {
          if (s[k] === ")") d++;
          else if (s[k] === "(") d--;
          k--;
        }
        return k + 1;
      }
      let j = i;
      while (j >= 0 && isTok(s[j])) {
        if (s[j] === "^") break;
        j--;
      }
      return j + 1;
    }
    for (let pass = 0; pass < 8; pass++) {
      let out = "";
      let last = 0;
      let i = 0;
      let hit = false;
      while (i < s0.length) {
        if (s0[i] === "/") {
          const L = leftStart(s0, i);
          const R = rightEnd(s0, i + 1);
          if (L >= last && L < i && R > i + 1) {
            let A = s0.slice(L, i).trim();
            let B = s0.slice(i + 1, R).trim();
            // 含中文或 □△○● 等占位符时不自动转上下分式（占位符排版会很怪）
            const hasCJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef\u25a0-\u25ff\u2600-\u27bf]/.test(A + B);
            const pureWords = /^[A-Za-z]+$/.test(A) && /^[A-Za-z]+$/.test(B);
            // 倒数关系：1/csc、1/sec、1/cot 等（数字/纯字母函数名）保持横排更清晰
            const reciprocal = /^[0-9]+$/.test(A) && /^[A-Za-z]+$/.test(B);
            // 单位比值：314rad/s、12V/4Ω、V/Ω 这类，两侧都是"数值+单位"或纯单位时保持横排，
            // 否则单位会被拆成上下两行，学生看不懂
            const UNIT_W = '(?:[0-9.]+)?(?:s|ms|us|ns|min|h|rad|deg|m|cm|mm|km|kg|g|A|V|W|Ω|Hz|kHz|MHz|Pa|N|J|C|F|H|L|dB|rpm|bit|B)';
            const unitRatio = new RegExp('^' + UNIT_W + '$').test(A) && new RegExp('^' + UNIT_W + '$').test(B);
            if (hasCJK) { i++; continue; }
            if (/y'/.test(s0.slice(Math.max(0, L - 2), R + 2)) && /y'\(/.test(s0.slice(L, R))) {
              /* fallthrough */
            }
            if (A && B && !pureWords && !reciprocal && !unitRatio && A.indexOf("@@") < 0 && B.indexOf("@@") < 0) {
              let pre = "";
              const pm = A.match(/^(lim|LIM)\s+/);
              if (pm) { pre = pm[0]; A = A.slice(pm[0].length).trim(); }
              if (A && B) {
                {
                let L2 = L;
                const before = s0.slice(Math.max(0, L - 12), L);
                const fm = before.match(/(\b(sin|cos|tan|cot|ln|log|exp|arcsin|arccos|arctan)\s+)$/i);
                if (fm) {
                  L2 = L - fm[0].length;
                  A = s0.slice(L2, i).trim();
                }
                out += s0.slice(last, L2) + pre + fracSpan(A, B);
              }
                last = R;
                i = R;
                hit = true;
                continue;
              }
            }
          }
        }
        i++;
      }
      out += s0.slice(last);
      s0 = out;
      if (!hit) break;
    }
    return s0.replace(/@@KF(\d+)@@/g, function (_, i) { return keep[+i]; });
  }
  function renderMathLine(expr) {
    return '<div class="mathline">' + mathHtml(expr) + "</div>";
  }

  /* ========== 页面：背单词 ========== */
  function wbExtraGridHtml() {
    const entries = [
      { key: "essays", ico: "📚", name: "40篇短文记单词", desc: "中英对照·语境记词" },
      { key: "readings", ico: "📖", name: "阅读理解精练", desc: "5篇25题·带解析" },
      { key: "reading-skills", ico: "🎯", name: "阅读解题技巧", desc: "主旨/细节/推理/词义" },
      { key: "phrases", ico: "💬", name: "高频短语300", desc: "日常考纲必备" },
      { key: "writing-sentences", ico: "📝", name: "写作高分句式", desc: "开头·中间·结尾" },
      { key: "writing-transitions", ico: "🔗", name: "万能过渡句", desc: "30组中英对照" },
      { key: "irregular", ico: "⚡", name: "不规则动词", desc: "过去式·过去分词" },
      { key: "grammar", ico: "🧠", name: "语法思维导图", desc: "15大专题速览" },
    ];
    return (
      '<div class="section-title">阅读 · 拓展学习</div>' +
      '<div class="wb-mode-grid">' +
      entries.map((e) =>
        '<button class="wb-mode-card" data-act="extra-go" data-name="' + e.key + '" type="button">' +
        '<div class="wb-mode-ico">' + e.ico + '</div>' +
        '<div class="wb-mode-name">' + e.name + '</div>' +
        '<div class="wb-mode-desc">' + e.desc + '</div>' +
        '</button>'
      ).join("") +
      '</div>'
    );
  }

  function viewWords() {
    setTitle("英语核心词汇", false);
    if (!window.WORDS || !window.WORDS.getStats) {
      // 失败态：词库下载失败时给明确提示 + 重试按钮，而不是无限转圈/无限重复注入
      if (window.__wbLoadFail) {
        return `<div class="card" style="padding:28px 18px;text-align:center">
          <div style="font-size:15px;font-weight:650;margin-bottom:6px">词库没能加载成功</div>
          <div class="muted" style="font-size:13px;line-height:1.7;margin-bottom:14px">可能是网络中断或首次下载被中断。<br>词库约 150KB，重试一般几秒内完成。</div>
          <button class="btn btn-primary" data-act="wb-reload" type="button" style="min-width:120px">重新加载词库</button>
        </div>`;
      }
      // 优先复用 boot 的去重加载器（避免背单词页和后台预加载各下一份 748KB）
      if (window.gxzsbEnsureWords) {
        window.gxzsbEnsureWords().then(function () {
          if (window.WORDS && window.WORDS.getStats) render();
          else { window.__wbLoadFail = 1; render(); }
        }, function () { window.__wbLoadFail = 1; render(); });
      } else {
        var s = document.createElement("script");
        s.src = "wordbook.js?v=" + (window.V || Date.now());
        s.onload = function () {
          if (window.WORDS && window.WORDS.getStats) render();
          else { window.__wbLoadFail = 1; render(); }
        };
        s.onerror = function () { window.__wbLoadFail = 1; render(); };
        document.head.appendChild(s);
      }
      return `<div class="card" style="padding:32px 18px;text-align:center">
        <div class="wb-loading-dots" aria-hidden="true"><i></i><i></i><i></i></div>
        <div style="font-size:14px;color:var(--text-sub);margin-top:4px">正在加载词库…</div>
      </div>`;
    }
    var S = window.WORDS.getStats();
    var goal = window.WORDS.getDailyGoal();
    var dueReview = window.WORDS.getDueReview();
    var pct = Math.round((S.mastered / S.total) * 100);
    return `
      <div class="wb-hero">
        <div class="wb-hero-title">英语核心词汇 ${S.total}</div>
        <div class="wb-hero-sub">SM-2 间隔重复 · 科学抗遗忘</div>
        <div class="wb-stats-row">
          <div class="wb-stat"><div class="wb-stat-num">${S.mastered}</div><div class="wb-stat-label">已掌握</div></div>
          <div class="wb-stat"><div class="wb-stat-num">${S.reviewing}</div><div class="wb-stat-label">复习中</div></div>
          <div class="wb-stat"><div class="wb-stat-num">${S.learning}</div><div class="wb-stat-label">学习中</div></div>
          <div class="wb-stat"><div class="wb-stat-num">${S.unlearned}</div><div class="wb-stat-label">未学</div></div>
        </div>
        <div class="wb-progress-bar"><div class="wb-progress-fill" style="width:${pct}%"></div></div>
        <div class="wb-progress-text">已掌握 ${pct}% · 今日学 ${S.today.learned||0} 复习 ${S.today.reviewed||0}</div>
      </div>

      <div class="wb-today-card">
        <div class="wb-today-row">
          <span class="wb-today-label">今日任务</span>
          <span class="wb-today-num">${S.today.learned||0}<span>/${goal} 新词</span></span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <button class="btn btn-primary btn-block" data-act="wb-start-new" type="button">
            学习新词 · 今日已学 ${S.today.learned||0}/${goal}
          </button>
          <button class="btn btn-wb-review btn-block" data-nav="word-review" type="button" ${dueReview.length ? "" : "disabled"}>
            复习单词 · ${dueReview.length} 个到期
          </button>
          <button class="btn btn-ghost btn-block" data-nav="word-list" type="button">
            浏览全部词汇 A-Z
          </button>
        </div>
        <div class="wb-goal-setting">
          <span>每日新词目标：</span>
          ${[10,20,30,50].map(function(n){
            return `<button class="chip ${n===goal?'is-active':''}" data-act="wb-set-goal" data-v="${n}" type="button">${n}</button>`;
          }).join("")}
        </div>
      </div>

      <div class="section-title">练习模式</div>
      <div class="wb-mode-grid">
        <button class="wb-mode-card" data-act="wb-start-quiz" data-mode="meaning" type="button">
          <div class="wb-mode-ico">📖</div>
          <div class="wb-mode-name">看词选义</div>
          <div class="wb-mode-desc">看英文选中文</div>
        </button>
        <button class="wb-mode-card" data-act="wb-start-quiz" data-mode="word" type="button">
          <div class="wb-mode-ico">🔤</div>
          <div class="wb-mode-name">看义选词</div>
          <div class="wb-mode-desc">看中文选英文</div>
        </button>
        <button class="wb-mode-card" data-act="wb-start-quiz" data-mode="spell" type="button">
          <div class="wb-mode-ico">✍️</div>
          <div class="wb-mode-name">拼写练习</div>
          <div class="wb-mode-desc">看释义拼单词</div>
        </button>
        <button class="wb-mode-card" data-act="wb-start-quiz" data-mode="mixed" type="button">
          <div class="wb-mode-ico">🎯</div>
          <div class="wb-mode-name">混合挑战</div>
          <div class="wb-mode-desc">三种题型随机</div>
        </button>
      </div>

      ${wbExtraGridHtml()}
    `;
  }

  function viewWordLearn() {
    setTitle("学习新词", true);
    var goal = window.WORDS.getDailyGoal();
    var newWords = window.WORDS.getNewWords(goal);
    if (!state.wbLearn) {
      state.wbLearn = {
        list: newWords,
        i: 0,
        shown: false,
        round: 1,
        wrongList: []
      };
      // 自动发音
      try {
        var firstWord = newWords[0];
        if (firstWord) {
          setTimeout(function() {
            try {
              if (window.speechSynthesis) window.speechSynthesis.cancel();
              var au = new Audio("https://dict.youdao.com/dictvoice?audio=" + encodeURIComponent(firstWord.w) + "&type=2");
              au.play().catch(function(){});
            } catch(e){}
          }, 300);
        }
      } catch(e){}
    }
    var L = state.wbLearn;
    // 第一轮背完，检查有没有需要复习的词
    if (L.i >= L.list.length && L.round === 1 && L.wrongList.length > 0) {
      // 进入第二轮极速复习
      L.round = 2;
      L.list = L.wrongList;
      L.i = 0;
      L.shown = false;
      L.wrongList = [];
    }
    if (L.i >= L.list.length) {
      var totalLearned = L.list.length;
      state.wbLearn = null;
      return `
        <div class="wb-done">
          <div class="wb-done-icon">🎉</div>
          <div class="wb-done-title">${L.round === 2 ? '极速复习完成！' : '今日新词学完啦！'}</div>
          <div class="wb-done-sub">共学习 ${totalLearned} 个单词</div>
          <button class="btn btn-primary btn-block" data-nav="words" type="button">返回单词本</button>
        </div>`;
    }
    var w = L.list[L.i];
    var prog = Math.round((L.i / L.list.length) * 100);
    var roundLabel = L.round === 2 ? '极速复习' : '今日新词';
    return `
      <div class="wb-immersive">
        <div class="wb-progress-bar" style="width:${prog}%"></div>
        <button class="wb-close-btn" data-nav="words" type="button">✕</button>
        <div class="wb-round-badge">${roundLabel} · ${L.i+1}/${L.list.length}</div>

        <div class="wb-card" id="wb-card-el" data-act="wb-card-touch">
          <div class="wb-card-inner">
            <div class="wb-word">${esc(w.w)}</div>
            <div class="wb-phonetic-row">
              <span class="wb-phonetic">/${esc(w.ph)}/</span>
              <button class="wb-speak-icon" data-act="wb-speak" data-word="${esc(w.w)}" type="button">🔊</button>
            </div>

            ${L.shown ? `
              <div class="wb-meaning-section">
                <div class="wb-pos-badge">${esc(w.pos)}</div>
                <div class="wb-meaning-text">${esc(w.m)}</div>
                ${w.ex && w.ex.length > 0 ? `<div class="wb-extra-tip">💡 ${esc(w.ex[0])}</div>` : ''}
              </div>
            ` : `
              <div class="wb-hint">点击卡片或上滑查看释义</div>
            `}
          </div>
        </div>

        <div class="wb-bottom-actions">
          ${L.shown ? `
            <div class="wb-mark-btns">
              <button class="btn-swipe-left" data-act="wb-mark" data-v="1" type="button">✕ 不认识</button>
              <button class="btn-swipe-up" data-act="wb-mark" data-v="2" type="button">○ 模糊</button>
              <button class="btn-swipe-right" data-act="wb-mark" data-v="3" type="button">✓ 认识</button>
            </div>
          ` : `
            <button class="btn-show-meaning" data-act="wb-show-meaning" type="button">显示释义</button>
          `}
        </div>
      </div>
      <script>
        (function(){
          var card = document.getElementById('wb-card-el');
          if (!card) return;
          var startX = 0, startY = 0;
          card.addEventListener('touchstart', function(e){
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
          }, {passive: true});
          card.addEventListener('touchend', function(e){
            var dx = e.changedTouches[0].clientX - startX;
            var dy = e.changedTouches[0].clientY - startY;
            var threshold = 60;
            var shown = window.state && window.state.wbLearn && window.state.wbLearn.shown;
            if (!shown) {
              if (dy < -threshold && Math.abs(dy) > Math.abs(dx)) {
                var btn = document.querySelector('[data-act="wb-show-meaning"]');
                if (btn) btn.click();
              }
              return;
            }
            try { navigator.vibrate && navigator.vibrate(20); } catch(e){}
            if (dx < -threshold && Math.abs(dx) > Math.abs(dy)) {
              var btn1 = document.querySelector('.btn-swipe-left');
              if (btn1) btn1.click();
            }
            else if (dx > threshold && Math.abs(dx) > Math.abs(dy)) {
              var btn3 = document.querySelector('.btn-swipe-right');
              if (btn3) btn3.click();
            }
            else if (dy < -threshold && Math.abs(dy) > Math.abs(dx)) {
              var btn2 = document.querySelector('.btn-swipe-up');
              if (btn2) btn2.click();
            }
          }, {passive: true});
        })();
      </script>
    `;
  }

  function viewWordReview() {
    setTitle("复习单词", true);
    var due = window.WORDS.getDueReview();
    if (!state.wbReview) {
      state.wbReview = { list: due, i: 0, flipped: false };
    }
    var R = state.wbReview;
    if (R.i >= R.list.length) {
      state.wbReview = null;
      return `
        <div class="wb-done">
          <div class="wb-done-icon">✅</div>
          <div class="wb-done-title">复习完成！</div>
          <div class="wb-done-sub">共复习 ${R.list.length} 个单词</div>
          <button class="btn btn-primary btn-block" data-nav="words" type="button">返回单词本</button>
        </div>`;
    }
    var w = R.list[R.i];
    var prog = Math.round((R.i / R.list.length) * 100);
    return `
      <div class="wb-card-wrap">
        <div class="wb-progress-text">${R.i+1} / ${R.list.length} · ${prog}%</div>
        <div class="wb-progress-bar"><div class="wb-progress-fill" style="width:${prog}%"></div></div>
        <div class="wb-card ${R.flipped?'flipped':''}" data-act="wb-flip-review">
          <div class="wb-card-front">
            <div class="wb-word">${esc(w.w)}</div>
            <div class="wb-phonetic">/${esc(w.ph)}/</div>
            <div class="wb-hint">点击卡片查看释义</div>
          </div>
          <div class="wb-card-back">
            <div class="wb-word">${esc(w.w)}</div>
            <div class="wb-phonetic">/${esc(w.ph)}/</div>
            <div class="wb-pos">${esc(w.pos)}</div>
            <div class="wb-meaning">${esc(w.m)}</div>
          </div>
        </div>
        <div class="wb-mark-btns" style="display:flex;gap:8px">
          <button class="btn btn-wb-forget" data-act="wb-mark-review" data-v="1" style="flex:1" type="button">不认识</button>
          <button class="btn btn-wb-hard" data-act="wb-mark-review" data-v="2" style="flex:1" type="button">模糊</button>
          <button class="btn btn-wb-know" data-act="wb-mark-review" data-v="3" style="flex:1" type="button">认识</button>
        </div>
      </div>
    `;
  }

  function viewWordQuiz() {
    setTitle("单词测验", true);
    var Q = state.wbQuiz;
    if (!Q || Q.i >= Q.list.length) {
      if (Q) {
        var correct = Q.correct || 0;
        var total = Q.list.length;
        var pct = total ? Math.round(correct / total * 100) : 0;
        state.wbQuiz = null;
        return `
          <div class="wb-done">
            <div class="wb-done-icon">${pct >= 80 ? '🏆' : pct >= 60 ? '👍' : '💪'}</div>
            <div class="wb-done-title">练习完成！</div>
            <div class="wb-done-sub">答对 ${correct}/${total} 题 · 正确率 ${pct}%</div>
            <button class="btn btn-primary btn-block" data-nav="words" type="button">返回单词本</button>
          </div>`;
      }
      return '<div class="empty">没有题目<button class="btn btn-primary" data-nav="words" type="button">返回</button></div>';
    }
    var q = Q.list[Q.i];
    var prog = Math.round((Q.i / Q.list.length) * 100);
    var modeLabel = {meaning: '看词选义', word: '看义选词', spell: '拼写练习'}[q.type] || '练习';
    
    if (q.type === 'spell') {
      return `
        <div class="wb-quiz-wrap">
          <div class="wb-progress-text">${Q.i+1} / ${Q.list.length} · ${modeLabel} · 正确率 ${Q.correct||0}/${Q.i}</div>
          <div class="wb-progress-bar"><div class="wb-progress-fill" style="width:${prog}%"></div></div>
          <div class="wb-quiz-card">
            <div class="wb-quiz-label">请根据释义拼写单词</div>
            <div class="wb-quiz-meaning">${esc(q.question)}</div>
            <div class="wb-quiz-phonetic">/${esc(q.phonetic)}/</div>
            <div class="wb-quiz-hint">提示：${esc(q.hint)}</div>
            <input type="text" class="wb-spell-input" id="wbSpellInput" placeholder="输入单词..." autocomplete="off" />
            ${Q.showAnswer ? `
              <div class="wb-quiz-result ${Q.lastCorrect ? 'correct' : 'wrong'}">
                ${Q.lastCorrect ? '✅ 正确！' : '❌ 正确答案：' + esc(q.answer)}
              </div>
            ` : ''}
          </div>
          <div class="wb-quiz-btns">
            ${!Q.showAnswer ? `
              <button class="btn btn-primary btn-block" data-act="wb-spell-submit" type="button">提交</button>
            ` : `
              <button class="btn btn-primary btn-block" data-act="wb-quiz-next" type="button">下一题</button>
            `}
          </div>
        </div>
      `;
    }
    
    // 选择题
    return `
      <div class="wb-quiz-wrap">
        <div class="wb-progress-text">${Q.i+1} / ${Q.list.length} · ${modeLabel} · 正确率 ${Q.correct||0}/${Q.i}</div>
        <div class="wb-progress-bar"><div class="wb-progress-fill" style="width:${prog}%"></div></div>
        <div class="wb-quiz-card">
          <div class="wb-quiz-label">${q.type === 'meaning' ? '这个单词是什么意思？' : '这个释义对应哪个单词？'}</div>
          <div class="wb-quiz-question">${esc(q.question)}</div>
          ${q.type === 'meaning' ? `<div class="wb-quiz-phonetic">/${esc(q.phonetic)}/</div>` : ''}
          <div class="wb-quiz-options">
            ${q.options.map(function(opt, idx) {
              var cls = '';
              if (Q.showAnswer) {
                if (opt === q.answer) cls = 'correct';
                else if (opt === Q.selected) cls = 'wrong';
              }
              return `<button class="wb-quiz-opt ${cls}" data-act="wb-quiz-answer" data-v="${esc(opt)}" type="button" ${Q.showAnswer ? 'disabled' : ''}>
                <span class="wb-opt-letter">${String.fromCharCode(65+idx)}</span>
                <span class="wb-opt-text">${esc(opt)}</span>
              </button>`;
            }).join('')}
          </div>
          ${Q.showAnswer ? `
            <div class="wb-quiz-answer-detail">
              <strong>${esc(q.word.w)}</strong> /${esc(q.word.ph)}/ ${esc(q.word.pos)} — ${esc(q.word.m)}
            </div>
          ` : ''}
        </div>
        ${Q.showAnswer ? `
          <div class="wb-quiz-btns">
            <button class="btn btn-primary btn-block" data-act="wb-quiz-next" type="button">下一题</button>
          </div>
        ` : ''}
      </div>
    `;
  }

  function viewKpDetail(kpName) {
    setTitle("考点精讲", true);
    const details = window.KP_DETAIL || {};
    const d = details[kpName];
    if (!d) {
      return `<div class="empty">没有找到「${esc(kpName)}」的精讲内容</div>`;
    }
    return `
      <div class="kp-detail">
        <div class="kp-title">${esc(d.title)}</div>
        <div class="kp-section">
          <div class="kp-section-title">📐 核心公式 / 概念</div>
          <div class="kp-formula">${esc(d.formula).replace(/\n/g, '<br>')}</div>
        </div>
        <div class="kp-section">
          <div class="kp-section-title">📝 解题方法</div>
          <div class="kp-method">${esc(d.method).replace(/\n/g, '<br>')}</div>
        </div>
        <div class="kp-section">
          <div class="kp-section-title">💡 典型例题</div>
          <div class="kp-example">${esc(d.example).replace(/\n/g, '<br>')}</div>
        </div>
        <button class="btn btn-primary btn-block" data-nav="bank" type="button">去刷这个考点的题</button>
      </div>
    `;
  }

  function viewWordList(letter) {
    setTitle("词汇浏览", true);
    state.wbLetter = letter || "all";
    var all = window.WORDS.WORDS;
    var letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
    var q = state.wbSearch || "";
    var pageSize = 100;
    // 切换字母或搜索时重置分页
    var curKey = (letter || "all") + "|" + q;
    if (state.wbListKey !== curKey) {
      state.wbListKey = curKey;
      state.wbListPage = 1;
    }
    var pageNo = state.wbListPage || 1;
    var list;
    if (q) {
      list = window.WORDS.searchWords(q);
    } else if (letter && letter !== "all") {
      list = all.filter(function(w){ return w.letter === letter.toUpperCase(); });
    } else {
      list = all;
    }
    var shown = list.slice(0, pageNo * pageSize);
    var hasMore = list.length > shown.length;
    var hashCount = all.filter(function(w){return w.letter === '#';}).length;
    return `
      <div class="wb-list">
        <div class="wb-search-box">
          <input type="text" id="wbSearchInput" placeholder="搜索单词或释义..." value="${esc(q)}" />
        </div>
        <div class="wb-letter-chips">
          <button class="chip ${!letter||letter==='all'?'is-active':''}" data-nav="word-list/all" type="button">全部</button>
          ${letters.map(function(l){
            var cnt = all.filter(function(w){return w.letter===l;}).length;
            if (cnt === 0) return "";
            return `<button class="chip ${letter===l?'is-active':''}" data-nav="word-list/${l}" type="button">${l}</button>`;
          }).join("")}
          ${hashCount > 0 ? `<button class="chip ${letter==='#'?'is-active':''}" data-nav="word-list/#" type="button">语法</button>` : ""}
        </div>
        <div class="wb-count">${list.length} 个词${q ? "" : " · 已显示 " + shown.length}</div>
        <div class="wb-word-list">
          ${shown.map(function(w){
            const isGram = w.letter === '#' || w.cat === 'gram';
            return `<div class="wb-word-item ${isGram ? 'is-gram' : ''}">
              <span class="wb-w">${esc(w.w)}</span>
              <span class="wb-ph">${esc(w.ph)}</span>
              <span class="wb-ps">${esc(w.pos)}</span>
              <span class="wb-mean">${esc(w.m)}</span>
              ${w.cat && w.cat !== '核心词汇' ? `<span class="wb-cat" style="font-size:10px;color:var(--text-sub);margin-left:auto;flex-shrink:0">${esc(w.cat)}</span>` : ""}
            </div>`;
          }).join("")}
        </div>
        ${hasMore ? `<button class="btn btn-ghost btn-block" data-act="wb-list-more" type="button" style="margin-top:12px">加载更多（已显示 ${shown.length} / ${list.length}）</button>` : ""}
      </div>
    `;
  }

  /* ========== 英语拓展学习（english-extra）========== */
  function loadingCard(name) {
    return '<div class="card" style="padding:40px;text-align:center;color:var(--text-sub)">正在加载' + esc(name || "数据") + '…</div>';
  }
  function wrapExtra(title, sub, inner) {
    return (
      '<div class="extra-hero"><div class="extra-hero-title">' + esc(title) + '</div>' +
      (sub ? '<div class="extra-hero-sub">' + esc(sub) + '</div>' : "") + '</div>' + inner
    );
  }
  function viewExtraHome() {
    setTimeout(function () { location.hash = "#/words"; }, 0);
    return "";
  }
  function openExtra(key) {
    if (!window.loadEnglishExtra) { toast("加载器未就绪"); return; }
    if (!window.isEnglishExtraLoaded()) toast("正在加载拓展资料…", 2500);
    window.loadEnglishExtra().then(function () {
      location.hash = "#/extra/" + key;
    }).catch(function () { toast("拓展资料加载失败，请刷新重试"); });
  }
  function viewExtra(key, sub) {
    const E = window.EN_EXTRA;
    if (!E) {
      // 深链接直接进入时自动加载，加载完重渲染
      if (window.loadEnglishExtra) {
        window.loadEnglishExtra().then(function () { render(); })
          .catch(function () { toast("拓展资料加载失败，请刷新重试"); });
      }
      return loadingCard("拓展资料");
    }
    if (key === "essays") return !sub ? viewEssayList() : viewEssay(parseInt(sub, 10));
    if (key === "readings") return !sub ? viewReadingList() : viewReadingDo(sub);
    if (key === "reading-skills") return viewReadingSkills();
    if (key === "phrases") return viewPhrases();
    if (key === "writing-sentences") return viewWritingSentences();
    if (key === "writing-transitions") return viewWritingTransitions();
    if (key === "irregular") return viewIrregular();
    if (key === "grammar") return viewGrammar(sub ? parseInt(sub, 10) : -1);
    return viewExtraHome();
  }

  /* 短文列表 */
  function viewEssayList() {
    setTitle("40篇短文记单词", true);
    const E = window.EN_EXTRA;
    return wrapExtra(
      "40篇短文记单词",
      "40 篇地道短文 · 中英对照 · 在语境中搞定考纲词汇",
      '<div class="card" style="padding:6px">' +
      E.essays.map(function (e) {
        return '<button class="extra-row" data-act="extra-go" data-name="essays/' + e.num + '" type="button">' +
          '<span class="extra-row-badge">' + e.num + '</span>' +
          '<span class="extra-row-main"><span class="extra-row-title">' + esc(e.enTitle) + '</span>' +
          '<span class="extra-row-sub">' + esc(e.cnTitle) + '</span></span>' +
          '<span class="extra-row-arrow">›</span></button>';
      }).join("") +
      '</div>'
    );
  }
  /* 单篇短文 */
  function viewEssay(num) {
    setTitle("短文 " + num, true);
    const E = window.EN_EXTRA;
    const e = E.essays.find(function (x) { return x.num === num; });
    if (!e) return wrapExtra("未找到", '<button class="btn btn-primary btn-block" data-act="extra-go" data-name="essays" type="button">返回列表</button>');
    if (!state.extra) state.extra = {};
    const mode = state.extra.essayMode || "both";
    function paras(t) {
      return String(t).split(/\n{1,}/).map(function (p) {
        p = p.trim();
        return p ? '<p style="margin:0 0 12px;line-height:1.85;font-size:15px">' + esc(p) + '</p>' : "";
      }).join("");
    }
    let body = "";
    if (mode === "en") body = paras(e.enBody);
    else if (mode === "cn") body = paras(e.cnBody);
    else body = paras(e.enBody) + '<div style="border-top:1px dashed var(--border);margin:18px 0"></div>' + paras(e.cnBody);
    const prev = E.essays.find(function (x) { return x.num === num - 1; });
    const next = E.essays.find(function (x) { return x.num === num + 1; });
    return (
      '<div class="essay-head">' +
      '<div class="essay-en-title">' + esc(e.enTitle) + '</div>' +
      '<div class="essay-cn-title">' + esc(e.cnTitle) + '</div>' +
      '<div class="essay-mode-switch">' +
      [["en", "英文"], ["both", "对照"], ["cn", "中文"]].map(function (m) {
        return '<button class="chip ' + (mode === m[0] ? "is-active" : "") + '" data-act="essay-mode" data-v="' + m[0] + '" type="button">' + m[1] + '</button>';
      }).join("") +
      '</div></div>' +
      '<div class="card" style="padding:16px">' + body + '</div>' +
      '<div style="display:flex;gap:8px;margin-top:12px">' +
      (prev ? '<button class="btn btn-ghost" style="flex:1" data-act="extra-go" data-name="essays/' + prev.num + '" type="button">‹ 上一篇</button>' : '<span style="flex:1"></span>') +
      '<button class="btn btn-ghost" data-act="extra-go" data-name="essays" type="button">目录</button>' +
      (next ? '<button class="btn btn-ghost" style="flex:1" data-act="extra-go" data-name="essays/' + next.num + '" type="button">下一篇 ›</button>' : '<span style="flex:1"></span>') +
      '</div>'
    );
  }

  /* 阅读理解列表 */
  function viewReadingList() {
    setTitle("阅读理解精练", true);
    const E = window.EN_EXTRA;
    return wrapExtra(
      "阅读理解精练",
      "5 篇 · 25 道客观题 · 先读文章再答题，逐题配解析",
      E.readings.map(function (r) {
        const first = r.passage.replace(/\s+/g, " ").slice(0, 90);
        return '<button class="extra-row" data-act="extra-go" data-name="readings/' + r.id + '" type="button">' +
          '<span class="extra-row-badge" style="background:color-mix(in srgb, var(--primary) 15%, transparent);color:var(--primary)">📖</span>' +
          '<span class="extra-row-main"><span class="extra-row-title">' + esc(r.task) + ' · ' + r.questions.length + ' 题</span>' +
          '<span class="extra-row-sub">' + esc(first) + '…</span></span>' +
          '<span class="extra-row-arrow">›</span></button>';
      }).join("")
    );
  }
  /* 阅读理解做题（独立状态机） */
  function viewReadingDo(id) {
    setTitle("阅读理解", true);
    const E = window.EN_EXTRA;
    const r = E.readings.find(function (x) { return x.id === id; });
    if (!r) return wrapExtra("未找到", '<button class="btn btn-primary btn-block" data-act="extra-go" data-name="readings" type="button">返回列表</button>');
    if (!state.reading || state.reading.id !== id) {
      state.reading = { id: id, i: 0, sel: {}, results: {}, submitted: {}, showPassage: true };
    }
    const R = state.reading;
    const q = r.questions[R.i];
    const letter = q.answer;
    const ai = letter.charCodeAt(0) - 65;
    const ansText = q.options[ai];
    const done = !!R.submitted[q.id];
    const curSel = R.sel[q.id];
    return (
      '<div class="reading-passage card" style="padding:0;overflow:hidden;margin-bottom:12px">' +
      '<button class="reading-passage-head" data-act="reading-toggle" type="button">📄 ' + esc(r.task) + ' · 文章（点击' + (R.showPassage ? "收起" : "展开") + '）</button>' +
      (R.showPassage ? '<div style="padding:14px;max-height:260px;overflow-y:auto;line-height:1.8;font-size:14px;white-space:pre-wrap;color:var(--text)">' + esc(r.passage) + '</div>' : "") +
      '</div>' +
      '<div class="card" style="padding:16px">' +
      '<div class="muted" style="font-size:12px;font-weight:700;margin-bottom:8px">第 ' + (R.i + 1) + ' / ' + r.questions.length + ' 题</div>' +
      '<div style="font-size:15px;font-weight:600;line-height:1.6;margin-bottom:14px">' + esc(q.stem) + '</div>' +
      q.options.map(function (opt, idx) {
        let cls = "opt";
        if (!done && curSel === opt) cls += " is-selected";
        if (done) {
          if (opt === ansText) cls += " is-correct";
          else if (curSel === opt) cls += " is-wrong";
        }
        return '<button class="' + cls + '" data-act="reading-pick" data-opt="' + attr(opt) + '" type="button" ' + (done ? "disabled" : "") + '>' +
          '<span class="key">' + "ABCD"[idx] + '</span><span>' + esc(opt) + '</span>' +
          (done ? (opt === ansText ? '<span class="mark">✓</span>' : curSel === opt ? '<span class="mark">✕</span>' : "") : "") +
          '</button>';
      }).join("") +
      (done ? '<div class="reading-result" style="margin-top:12px">' +
        (R.results[q.id] ? '<div style="color:var(--success);font-weight:700;margin-bottom:8px">✓ 回答正确</div>' : '<div style="color:var(--danger);font-weight:700;margin-bottom:8px">✕ 回答错误</div>') +
        '<div style="font-size:13px;color:var(--text-sub);margin-bottom:6px">正确答案：<b style="color:var(--text)">' + letter + '. ' + esc(ansText) + '</b></div>' +
        '<details class="reading-analysis" style="margin-top:8px"><summary style="font-size:13px;font-weight:600;color:var(--text-sub)">查看解析</summary>' +
        '<div style="margin-top:10px;line-height:1.8;font-size:14px;white-space:pre-wrap">' + esc(q.analysis) + '</div></details>' +
        '</div>'
        : '<button class="btn btn-primary btn-block" style="margin-top:14px" data-act="reading-submit" type="button">提交本题</button>') +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-top:12px">' +
      '<button class="btn btn-ghost" style="flex:1" data-act="reading-nav" data-v="prev" ' + (R.i === 0 ? "disabled" : "") + ' type="button">上一题</button>' +
      '<button class="btn btn-ghost" data-act="extra-go" data-name="readings" type="button">篇目</button>' +
      '<button class="btn btn-ghost" style="flex:1" data-act="reading-nav" data-v="next" ' + (R.i === r.questions.length - 1 ? "disabled" : "") + ' type="button">下一题</button>' +
      '</div>'
    );
  }

  /* 阅读技巧 */
  function viewReadingSkills() {
    setTitle("阅读解题技巧", true);
    const E = window.EN_EXTRA;
    // 兼容字符串与对象（{t,d,forms/signal}）
    function rsList(arr) {
      return (arr || []).map(function (o) {
        if (typeof o === "string") return '<div class="rs-item">' + esc(o) + '</div>';
        let h = '<div class="rs-obj"><div class="rs-obj-t">' + esc(o.t || "") + '</div>';
        if (o.d) h += '<div class="rs-obj-d">' + esc(o.d) + '</div>';
        if (o.forms && o.forms.length) h += o.forms.map(function (f) { return '<div class="rs-obj-form">' + esc(f) + '</div>'; }).join("");
        if (o.signal) h += '<div class="rs-obj-sig">信号词：' + esc(o.signal) + '</div>';
        h += '</div>';
        return h;
      }).join("");
    }
    function block(label, arr, color) {
      if (!arr || !arr.length) return "";
      return '<div class="rs-block"><span class="rs-label" style="color:' + color + '">' + label + '</span>' + rsList(arr) + '</div>';
    }
    const cards = E.readingSkills.map(function (s) {
      return '<div class="card" style="padding:16px;margin-bottom:10px">' +
        '<div style="font-size:16px;font-weight:700;margin-bottom:6px">' + esc(s.name) + '</div>' +
        '<div style="font-size:13px;color:var(--text-sub);line-height:1.7;margin-bottom:10px">' + esc(s.key) + '</div>' +
        block("常见命题形式", s.types, "#3b82f6") +
        (s.method ? '<div class="rs-block"><span class="rs-label" style="color:var(--success)">解题方法</span>' +
          '<div style="line-height:1.85;font-size:14px;white-space:pre-wrap">' + esc(s.method) + '</div></div>' : "") +
        block("常考位置 / 定位", s.positions, "#8b5cf6") +
        block("易错陷阱", s.traps, "#ef4444") +
        '</div>';
    }).join("");
    return wrapExtra("阅读解题技巧", "四大题型 · 识别命题特征 · 掌握方法与陷阱", cards);
  }

  /* 高频短语 */
  function viewPhrases() {
    setTitle("高频短语", true);
    const E = window.EN_EXTRA;
    return wrapExtra(
      "高频短语 300",
      "日常会话与考纲高频 · 输入关键词可筛选",
      '<div class="search-box" style="margin-bottom:10px">' +
      '<input id="phraseSearch" type="search" placeholder="搜索英文或中文…" autocomplete="off" /></div>' +
      '<div class="card" style="padding:6px" id="phraseList">' +
      E.phrases.map(function (p) {
        return '<div class="phrase-item"><span class="phrase-en">' + esc(p.en) + '</span><span class="phrase-cn">' + esc(p.cn) + '</span></div>';
      }).join("") +
      '</div>'
    );
  }

  /* 写作高分句式 */
  function viewWritingSentences() {
    setTitle("写作高分句式", true);
    const E = window.EN_EXTRA;
    const groups = [
      ["opening", "开头句", "#3b82f6"],
      ["middle", "中间展开句", "#10b981"],
      ["ending", "结尾句", "#f59e0b"],
      ["killers", "加分绝杀句", "#8b5cf6"]
    ];
    const body = groups.map(function (g) {
      const list = E.writing.sentences[g[0]] || [];
      return '<div style="margin-bottom:16px">' +
        '<div class="ws-group-title" style="color:' + g[2] + '">' + g[1] + ' · ' + list.length + ' 句</div>' +
        list.map(function (x) {
          return '<div class="ws-item"><div class="ws-en">' + esc(x.en) + '</div><div class="ws-cn">' + esc(x.cn) + '</div></div>';
        }).join("") + '</div>';
    }).join("");
    return wrapExtra("写作高分句式", "开头 · 中间 · 结尾模板，直接套用", '<div class="card" style="padding:16px">' + body + '</div>');
  }

  /* 万能过渡句 */
  function viewWritingTransitions() {
    setTitle("万能过渡句", true);
    const E = window.EN_EXTRA;
    const body = E.writing.transitions.map(function (t, i) {
      return '<div class="card" style="padding:14px;margin-bottom:10px">' +
        '<div style="font-size:14px;font-weight:700;margin-bottom:8px">' + (i + 1) + '. ' + esc(t.cn) + '</div>' +
        '<div style="margin-bottom:8px">' + t.ex.map(function (x) {
          return '<div class="ws-en" style="margin-bottom:4px">' + esc(x) + '</div>';
        }).join("") + '</div>' +
        (t.ce ? '<div class="ws-cn" style="margin-bottom:4px">例：' + esc(t.ce) + '</div>' : "") +
        (t.ee ? '<div class="ws-en" style="color:var(--text-sub)">' + esc(t.ee) + '</div>' : "") +
        '</div>';
    }).join("");
    return wrapExtra("万能过渡句", "30 组过渡表达 · 中英对照 · 让文章更连贯", body);
  }

  /* 不规则动词 */
  function viewIrregular() {
    setTitle("不规则动词", true);
    const E = window.EN_EXTRA;
    const types = {};
    E.irregular.forEach(function (x) {
      const k = x.type || "ABC";
      (types[k] = types[k] || []).push(x);
    });
    const body = Object.keys(types).map(function (k) {
      return '<div class="irr-group-title">变形类型 ' + esc(k) + ' · ' + types[k].length + ' 个</div>' +
        '<div class="card" style="padding:6px;margin-bottom:14px">' +
        types[k].map(function (x) {
          return '<div class="irr-row">' +
            '<div class="irr-base">' + esc(x.base) + '<div class="irr-cn">' + esc(x.cn) + '</div></div>' +
            '<div class="irr-forms">' +
            '<span>' + esc(x.past) + '</span>' +
            '<span>' + esc(x.pp) + '</span>' +
            (x.ing ? '<span>' + esc(x.ing) + '</span>' : "") +
            '</div></div>';
        }).join("") + '</div>';
    }).join("");
    return wrapExtra("不规则动词 114", "原形 · 过去式 · 过去分词（· 现在分词）", body);
  }

  /* 语法思维导图 */
  function viewGrammar(idx) {
    setTitle("语法思维导图", true);
    const E = window.EN_EXTRA;
    if (idx === -1 || isNaN(idx)) {
      return wrapExtra(
        "语法思维导图",
        "15 大语法专题 · 点进去看知识要点",
        '<div class="card" style="padding:6px">' +
        E.grammar.map(function (g, i) {
          return '<button class="extra-row" data-act="extra-go" data-name="grammar/' + i + '" type="button">' +
            '<span class="extra-row-badge" style="background:color-mix(in srgb, #8b5cf6 15%, transparent);color:#a78bfa">🧠</span>' +
            '<span class="extra-row-main"><span class="extra-row-title">' + esc(g.name) + '</span>' +
            '<span class="extra-row-sub">' + g.groups.length + ' 个知识模块</span></span>' +
            '<span class="extra-row-arrow">›</span></button>';
        }).join("") + '</div>'
      );
    }
    const g = E.grammar[idx];
    if (!g) return wrapExtra("未找到", '<button class="btn btn-primary btn-block" data-act="extra-go" data-name="grammar" type="button">返回列表</button>');
    const body = g.groups.map(function (gr) {
      return '<div class="card" style="padding:14px;margin-bottom:10px">' +
        '<div style="font-size:15px;font-weight:700;margin-bottom:10px">' + esc(gr.title) + '</div>' +
        gr.items.map(function (it) { return '<div class="gr-item">' + esc(it) + '</div>'; }).join("") +
        '</div>';
    }).join("");
    return (
      '<div class="extra-hero"><div class="extra-hero-title">' + esc(g.name) + '</div>' +
      '<div class="extra-hero-sub">' + g.groups.length + ' 个知识模块</div></div>' +
      body +
      '<button class="btn btn-ghost btn-block" data-act="extra-go" data-name="grammar" type="button">返回语法列表</button>'
    );
  }

  /* ========== 2027 官方考纲 ========== */
  function viewSyllabus(subjId) {
    setTitle("2027 考纲", true);
    const S = window.SYLLABUS;
    if (!S) return '<div class="empty">考纲数据加载中<button class="btn btn-primary" data-nav="home" type="button">回首页</button></div>';
    const subs = S.subjects;
    if (!subjId) subjId = subs[0].id;
    const cur = subs.find(function(x){return x.id===subjId}) || subs[0];
    const chips = subs.map(function(x){
      return `<button class="chip ${x.id===subjId?'is-active':''}" data-nav="syllabus/${x.id}" type="button">${x.name}</button>`;
    }).join("");
    let html = `
      <p class="muted" style="font-size:12.5px;margin:2px 0 10px">${S.meta.year} 年版 · 来源广西招生考试院</p>
      <div style="overflow-x:auto;padding-bottom:6px">${chips}</div>
      <div class="card" style="margin-top:12px">
        <div class="row-between"><b style="font-size:17px">${cur.name}</b><span class="pill" style="background:${cur.color}22;color:${cur.color}">${cur.score} 分</span></div>
        <p class="muted" style="margin:6px 0 0">${cur.time} 分钟 · 闭卷笔试</p>
      </div>`;
    if (cur.structure && cur.structure.length) {
      html += `<div class="section-title">题型结构</div>
      <div class="card" style="overflow-x:auto">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
      <tr style="text-align:left"><th style="padding:6px 4px;border-bottom:1px solid var(--border)">题型</th><th style="padding:6px 4px;border-bottom:1px solid var(--border)">题量</th><th style="padding:6px 4px;border-bottom:1px solid var(--border)">分值</th><th style="padding:6px 4px;border-bottom:1px solid var(--border)">小计</th></tr>
      ${cur.structure.map(function(r){
        return `<tr><td style="padding:6px 4px;border-bottom:1px solid var(--border)">${r[0]}</td><td style="padding:6px 4px;border-bottom:1px solid var(--border)">${r[1]}</td><td style="padding:6px 4px;border-bottom:1px solid var(--border)">${r[2]}</td><td style="padding:6px 4px;border-bottom:1px solid var(--border)"><b>${r[3]}</b></td></tr>`;
      }).join("")}
      </table></div>`;
    }
    (cur.chapters||[]).forEach(function(ch){
      html += `<div class="section-title">${ch.title}</div>`;
      ch.points.forEach(function(p){
        // v4.0：考纲原文是「函数三要素…；有界/单调…；反函数…」这种分号串联长句，
        // 手机上读成一坨。按分号拆成条目，一条一行，扫读成本立刻降下来。
        const segs = String(p[1] || "").split(/；|;/).map(function(s){ return s.trim(); }).filter(Boolean);
        const body = segs.length > 1
          ? `<ul class="syl-list">${segs.map(function(s){ return `<li>${esc(s)}</li>`; }).join("")}</ul>`
          : `<p style="margin:6px 0 0;font-size:13.5px;line-height:1.7;color:var(--text-2)">${esc(p[1])}</p>`;
        html += `<div class="card" style="margin-bottom:10px">
          <div style="font-weight:600;color:${cur.color}">${p[0]}</div>
          ${body}
        </div>`;
      });
    });
    if (subjId === "ee" || subjId === "c" || subjId === "net") {
      const mc = S.majorCombined;
      html += `<div class="section-title">专业合卷题型（三门共用）</div>
      <div class="card" style="overflow-x:auto">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
      <tr style="text-align:left"><th style="padding:6px 4px;border-bottom:1px solid var(--border)">题型</th><th style="padding:6px 4px;border-bottom:1px solid var(--border)">题量</th><th style="padding:6px 4px;border-bottom:1px solid var(--border)">每题</th><th style="padding:6px 4px;border-bottom:1px solid var(--border)">小计</th></tr>
      ${mc.structure.map(function(r){return `<tr><td style="padding:6px 4px;border-bottom:1px solid var(--border)">${r[0]}</td><td style="padding:6px 4px;border-bottom:1px solid var(--border)">${r[1]}</td><td style="padding:6px 4px;border-bottom:1px solid var(--border)">${r[2]}</td><td style="padding:6px 4px;border-bottom:1px solid var(--border)"><b>${r[3]}</b></td></tr>`}).join("")}
      </table>
      <p class="muted" style="margin:8px 0 0;font-size:12px">${mc.note}</p></div>`;
    }
    html += `<div class="disclaimer">本页依据 2027 年版官方考纲整理，仅供复习参考，请以广西招生考试院正式文件为准。</div>`;
    return html;
  }

  function hideNav() {
    const side = $("#sideNav");
    const tab = $("#tabbar");
    if (side) {
      side.innerHTML = "";
      side.classList.add("is-hidden");
    }
    if (tab) {
      tab.innerHTML = "";
      tab.classList.add("is-hidden");
    }
    const frame = document.querySelector(".app-frame");
    if (frame) frame.classList.add("nav-hidden");
  }

  function showNav() {
    const side = $("#sideNav");
    const tab = $("#tabbar");
    if (side) side.classList.remove("is-hidden");
    if (tab) tab.classList.remove("is-hidden");
    const frame = document.querySelector(".app-frame");
    if (frame) frame.classList.remove("nav-hidden");
  }

  /* 事件由 document 级委托统一绑定；此函数供登录页等调用以保持接口兼容 */
  function bindEvents() {}

  var _lastRouteKey = null;
  function render() {
    const { route, params } = parseHash();
    state.route = route;
    // 进入主界面（已登录或游客）后，才启动题库数据后台加载（幂等）：
    // 未登录停留登录页时不下载数据，弱网下也不与登录认证请求抢占带宽
    // 游客模式（isGuest）也能刷题，所以只要不在登录页就加载数据
    var isLoginPage = (route === "login" || route === "register");
    if (!isLoginPage && window.gxzsbEnsureData) {
      try { window.gxzsbEnsureData(); } catch (e) {}
    }
    // 仅在「路由切换」时回到顶部；同一页面的数据加载/状态刷新保持滚动位置，
    // 避免用户正在浏览时异步加载完成被强制拉回顶部
    var routeKey = route + "|" + params.join("/");
    var routeChanged = routeKey !== _lastRouteKey;
    var savedScrollY = (routeChanged) ? 0 : window.scrollY;
    if (routeChanged) {
      window.scrollTo(0, 0);
      _lastRouteKey = routeKey;
    }
    const app = $("#app");
    // 重置沉浸式模式
    document.body.classList.remove('wb-immersive-mode');
    document.body.style.background = '';
    // login 为公开页，未登录也可访问
    if (route === "login") {
      app.innerHTML = viewLogin();
      hideNav(); bindEvents(); return;
    }
    // 数据未就绪也直接渲染首页（空数据），后台加载完自动刷新，不再卡住转圈
    // V5.3.26 登录入口策略：打开站点先显示登录页；用户主动点「先逛逛」后写 guest 标记，
    // 之后刷新/直达任意内页都以游客进入、不再自动弹登录；想登录可在「我的」页进入。
    // 已登录用户（含会话恢复中）正常放行；会话令牌恢复期间显示轻量加载，避免闪登录页。
    if (route !== "login" && !state.user) {
      if (isGuestFlag()) {
        state.user = { isGuest: true };
      } else if (hasStoredAuthToken() && state.authLoading) {
        app.innerHTML = '<div style="min-height:50vh;display:grid;place-items:center;color:var(--text-sub,#6B7280);font-size:14px">正在恢复登录状态…</div>';
        hideNav();
        return;
      } else {
        // replaceState 同步地址栏但不触发 hashchange，避免登录页被二次 render、入场动画重播；
        // 同时替换掉被拦截的内页历史条目，用户按返回不会又回到登录墙
        if (location.hash !== "#/login") {
          try { history.replaceState(null, "", "#/login"); }
          catch (e) { location.hash = "#/login"; }
        }
        state.route = "login";
        app.innerHTML = viewLogin();
        hideNav();
        return;
      }
    }
    try {
      if (route === "bank") app.innerHTML = viewBank();
      else if (route === "subject") app.innerHTML = viewSubject(params[0] ? decodeURIComponent(params[0]) : "高等数学");
      else if (route === "practice") app.innerHTML = viewPractice();
      else if (route === "report") app.innerHTML = viewReport();
      else if (route === "exam-history") app.innerHTML = viewExamHistory();
      else if (route === "mock") app.innerHTML = viewMock();
      else if (route === "exam-start") app.innerHTML = viewExamStart(params[0] ? decodeURIComponent(params[0]) : "");
      else if (route === "stats") app.innerHTML = viewStats();
      else if (route === "wrong") app.innerHTML = viewWrong();
      else if (route === "formula") app.innerHTML = viewFormula();
      else if (route === "resources") app.innerHTML = viewResources();
      else if (route === "learn") app.innerHTML = viewLearn();
      else if (route === "learn-point") app.innerHTML = viewLearnDetail(params[0] || "");
      else if (route === "syllabus") app.innerHTML = viewSyllabus(params[0] ? decodeURIComponent(params[0]) : "");
      else if (route === "exam-info") app.innerHTML = viewExamInfo();
      else if (route === "schools") app.innerHTML = viewSchools();
      else if (route === "me") app.innerHTML = viewMe();
      else if (route === "search") app.innerHTML = viewSearch();
      else if (route === "words") app.innerHTML = viewWords();
      else if (route === "word-learn") {
        document.body.classList.add('wb-immersive-mode');
        document.body.style.background = '#12151C';
        app.innerHTML = viewWordLearn();
      }
      else if (route === "word-review") app.innerHTML = viewWordReview();
      else if (route === "word-list") app.innerHTML = viewWordList(params[0] || "");
      else if (route === "word-quiz") app.innerHTML = viewWordQuiz();
      else if (route === "extra") app.innerHTML = viewExtra(params[0] ? decodeURIComponent(params[0]) : "", params[1] ? decodeURIComponent(params[1]) : "");
      else if (route === "kp-detail") app.innerHTML = viewKpDetail(params[0] || "");
      else {
        state.route = "home";
        app.innerHTML = viewHome();
      }
    } catch (err) {
      // 调试：渲染异常时显示错误信息，避免白屏不知道哪里出问题
      app.innerHTML = '<div class="empty" style="padding:40px 16px;text-align:center">' +
        '<div style="font-size:18px;margin-bottom:12px">页面渲染出错了</div>' +
        '<pre style="text-align:left;font-size:12px;background:#f5f5f5;padding:12px;border-radius:8px;overflow:auto">' +
        String(err && err.message || err) + '\n\n' + (err && err.stack || '').slice(0, 500) +
        '</pre>' +
        '<div><button class="btn btn-primary" data-nav="home" type="button">回首页</button></div>' +
      '</div>';
      console.error("render error:", err);
    }
    renderNav();
    // 路由切换后把焦点移到主内容，便于读屏用户感知新页面；同路由刷新不抢焦点
    if (routeChanged) {
      requestAnimationFrame(() => {
        var main = $("#app");
        if (main) main.focus({ preventScroll: true });
      });
    }
    // 同路由刷新时恢复滚动位置（避免点击专业 chip 等操作被拉回顶部）
    if (savedScrollY > 0) {
      requestAnimationFrame(() => {
        window.scrollTo(0, savedScrollY);
        setTimeout(() => window.scrollTo(0, savedScrollY), 50);
      });
    }
    // 防呆：非登录页底部导航被误清空时自动补回
    if (state.route !== "login" && state.user && $("#tabbar") && !$("#tabbar").innerHTML) {
      renderNav();
    }
    if (state.route === "formula") formulaFilter();
    // V5.2.9 做题页：切题后题号圆点自动居中到当前题
    if (state.route === "practice") scrollActiveDotIntoView();
    // 倒计时全局生效：离开练习页也继续，到点自动交卷
    ensureExamTimer();
    if (route === "search") {
      const el = document.getElementById("searchInput");
      if (el) {
        const n = el.value.length;
        el.setSelectionRange(n, n);
        let _searchTimer = null;
        el.oninput = () => {
          if (_searchTimer) clearTimeout(_searchTimer);
          _searchTimer = setTimeout(() => {
            state.searchQ = el.value;
            render();
          }, 200);
        };
      }
    }
    if (route === "practice") {
      // 阅读填空题组（fillInput_i）：输入即按题持久化，供模考交卷统一判分与切题恢复
      var _fs = state.session;
      if (_fs && _fs.q && _fs.q[_fs.i] && _fs.q[_fs.i].blanks) {
        var _fq = _fs.q[_fs.i];
        _fq.blanks.forEach(function (_, bi) {
          var inp = document.getElementById("fillInput_" + bi);
          if (inp && !inp.disabled) {
            inp.oninput = function () {
              _fs.answers = _fs.answers || {};
              var cur = (_fs.answers[_fq.id] && Array.isArray(_fs.answers[_fq.id].blanks)) ? _fs.answers[_fq.id] : { blanks: [] };
              if (!Array.isArray(cur.blanks)) cur.blanks = [];
              cur.blanks[bi] = inp.value;
              _fs.answers[_fq.id] = cur;
              saveSession();
            };
          }
        });
      }
      var fi = document.getElementById("fillInput");
      if (fi && !fi.disabled) {
        // 单空 fill/calc 输入：实时写入 s.sel；模考统一交卷时同步落 s.answers，
        // 否则模考无逐题提交按钮，输入只停留在 DOM、切题/交卷读到空值（英语 q.blanks 走上方专门监听）。
        fi.oninput = function () {
          var _fs2 = state.session;
          if (_fs2 && _fs2.q && _fs2.q[_fs2.i]) {
            var _q2 = _fs2.q[_fs2.i];
            _fs2.sel = fi.value;
            if (_fs2.exam && !_q2.reading && !_q2.blanks) {
              _fs2.answers = _fs2.answers || {};
              _fs2.answers[_q2.id] = fi.value;
            }
          }
        };
        fi.onkeydown = function(e) {
          if (e.key === "Enter") { e.preventDefault(); submitQ(); }
        };
      }
    }
    if (route === "word-list") {
      var wel = document.getElementById("wbSearchInput");
      if (wel) {
        // 不自动 focus（避免进单词页就弹键盘）；只绑 input 监听
        wel.oninput = function() {
          state.wbSearch = wel.value;
          render();
        };
      }
    }
    if (route === "me") refreshOfflineStat();
    if (route === "schools") {
      var si = document.getElementById("schoolSearch");
      if (si) {
        // 只在用户主动聚焦过搜索框后才保持焦点；不再每次 render 自动 focus（避免点筛选/专业 chip 时键盘反复弹出导致页面跳动）
        var _searchTimer = null;
        si.oninput = function() {
          state.schoolQ = si.value;
          clearTimeout(_searchTimer);
          _searchTimer = setTimeout(function() {
            var _sy = window.scrollY;
            render();
            var _si2 = document.getElementById("schoolSearch");
            if (_si2) { _si2.focus(); _si2.setSelectionRange(_si2.value.length, _si2.value.length); }
            window.scrollTo(0, _sy);
            requestAnimationFrame(() => window.scrollTo(0, _sy));
          }, 300);
        };
      }
    }
    if (route === "word-quiz") {
      var spellInp = document.getElementById("wbSpellInput");
      if (spellInp && !state.wbQuiz.showAnswer) {
        spellInp.focus();
        spellInp.onkeydown = function(e) {
          if (e.key === "Enter") {
            e.preventDefault();
            var btn = document.querySelector('[data-act="wb-spell-submit"]');
            if (btn) btn.click();
          }
        };
      }
    }
    // 短语搜索：实时筛选，不重渲染
    var phraseInp = document.getElementById("phraseSearch");
    if (phraseInp) {
      phraseInp.addEventListener("input", function () {
        var kw = phraseInp.value.trim().toLowerCase();
        var items = document.querySelectorAll("#phraseList .phrase-item");
        items.forEach(function (it) {
          it.style.display = (!kw || it.textContent.toLowerCase().indexOf(kw) >= 0) ? "" : "none";
        });
      });
    }
    updateSyncBar();
  }

  /* 离线缓存状态：显示已缓存资源数与估算大小 */
  function refreshOfflineStat() {
    var el = document.getElementById("offlineCacheStat");
    if (!el) return;
    if (!window.caches) { el.textContent = "浏览器不支持缓存"; return; }
    try {
      caches.keys().then(function (keys) {
        var gxzKeys = keys.filter(function (k) { return k.indexOf("gxzsb-") === 0; });
        if (!gxzKeys.length) { el.textContent = "未缓存"; return; }
        var totalSize = 0, totalCount = 0;
        Promise.all(gxzKeys.map(function (k) {
          return caches.open(k).then(function (c) {
            return c.keys().then(function (reqs) {
              totalCount += reqs.length;
              return Promise.all(reqs.map(function (r) {
                return c.match(r).then(function (res) {
                  if (res && res.headers.get("content-length")) totalSize += parseInt(res.headers.get("content-length"), 10) || 0;
                  else if (res) totalSize += 50000; // 估算
                });
              }));
            });
          });
        })).then(function () {
          var mb = (totalSize / 1048576).toFixed(1);
          el.textContent = totalCount + " 个资源 · 约 " + mb + " MB";
        });
      });
    } catch (e) { el.textContent = "统计失败"; }
  }

  /* 全局同步状态条：游客/已登录/同步中/同步失败 四态可视 */
  function updateSyncBar() {
    var bar = document.getElementById("syncBar");
    if (!bar) return;
    var txt = document.getElementById("syncBarText");
    bar.classList.remove("is-cloud", "is-syncing", "is-error");
    var u = activeUser();
    if (!u) {
      txt.textContent = "📱 本地模式 · 进度保存在本机";
      return;
    }
    if (syncUI.status === "syncing") {
      bar.classList.add("is-syncing");
      txt.textContent = "☁️ 正在同步到云端…";
    } else if (syncUI.status === "error" || load("gxzsb.syncQueue", null)) {
      bar.classList.add("is-error");
      txt.textContent = "⚠ 同步失败，进度暂存本地";
    } else {
      bar.classList.add("is-cloud");
      var t = syncUI.at ? new Date(syncUI.at) : new Date();
      var hh = String(t.getHours()).padStart(2, "0"), mm = String(t.getMinutes()).padStart(2, "0");
      txt.textContent = "☁️ 已同步云端（" + hh + ":" + mm + "）· 多设备备份";
    }
  }

  /* ========== events ========== */
  document.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-act],[data-nav]");
    if (!t) return;
    const nav = t.getAttribute("data-nav");
    const act = t.getAttribute("data-act");
    if (!act && nav) return go(nav);

    if (act === "preload-offline") {
      const files = OFFLINE_FILES;
      const btn = document.getElementById("offlineBtn");
      const txt = document.getElementById("offlineBarTxt");
      if (btn) btn.disabled = true;
      let done = 0;
      for (const f of files) {
        try {
          if (txt) txt.textContent = "正在下载 " + f + "（" + done + "/" + files.length + "）…";
          await fetch(f + "?v=" + window.V, { cache: "force-cache" }).then(function(r){ return r.ok ? r.blob() : null; });
        } catch (e) {}
        done++;
        if (txt) txt.textContent = "已下载 " + done + "/" + files.length + "（没网也能刷题）";
      }
      if (txt) txt.textContent = "✅ 全部题库已离线可用，断网也能刷";
      if (btn) { btn.textContent = "已完成"; btn.disabled = true; }
      refreshOfflineStat();
      return;
    }

    if (act === "clear-offline-cache") {
      confirmModal("清除离线缓存", "下次刷题需重新联网加载题库，但本地学习进度不受影响。", async function () {
        try {
          if (window.caches) {
            const keys = await caches.keys();
            await Promise.all(keys.filter(k => k.indexOf("gxzsb-") === 0).map(k => caches.delete(k)));
          }
          toastLite("离线缓存已清除");
        } catch (e) { toastLite("清除失败：" + (e.message || e)); }
        refreshOfflineStat();
      }, { okText: "清除" });
      return;
    }

    if (act === "report-question") {
      const qid = t.getAttribute("data-id");
      const q = qById(qid);
      if (!q) { toastLite("题目未找到"); return; }
      var reason = prompt("请简要说明这道题的问题（如：答案错误/解析不清/题目残缺）：", "");
      if (reason && reason.trim()) {
        var reports = load("gxzsb.qreports", []);
        if (!Array.isArray(reports)) reports = [];
        reports.push({ id: qid, subj: q.subject, stem: String(q.stem).slice(0, 80), reason: reason.trim(), at: Date.now() });
        save("gxzsb.qreports", reports);
        toastLite("已记录反馈，感谢！共 " + reports.length + " 条待汇总");
      }
      return;
    }

    if (act === "learn-open") {
      go("learn-point/" + t.getAttribute("data-id"));
      render();
    } else if (act === "learn-subj") {
      state.learnSubj = t.getAttribute("data-v");
      state.learnChapterSel = -1;
      render();
    } else if (act === "learn-chapter") {
      state.learnChapterSel = parseInt(t.getAttribute("data-ci"), 10);
      document.querySelectorAll(".fnav-chip").forEach(function (c) {
        c.classList.toggle("is-active", parseInt(c.getAttribute("data-ci"), 10) === state.learnChapterSel);
      });
      var ll = document.getElementById("learnList");
      if (ll) ll.innerHTML = buildLearnListHTML(state.learnSubj);
      window.scrollTo({ top: 0, behavior: "auto" });
    } else if (act === "learn-back-list") {
      go("learn");
      render();
    } else if (act === "learn-back-bank" || act === "go-learn") {
      go(act === "go-learn" ? "learn" : "bank");
      render();
    } else if (act === "learn-practice") {
      const pts = t.getAttribute("data-p");
      const subj = t.getAttribute("data-subj") || "";
      // 先按知识点精确找（限定当前科目）
      let pool = Q.filter(function(q){ return q.knowledgePoint === pts && (!subj || q.subject === subj); });
      // 再模糊找
      if (!pool.length) pool = Q.filter(function(q){ return (q.knowledgePoint||"").indexOf(pts) >= 0 && (!subj || q.subject === subj); });
      if (!pool.length) pool = Q.filter(function(q){ return (q.stem||"").indexOf(pts) >= 0 && (!subj || q.subject === subj); });
      // 还找不到就直接用当前科目
      if (!pool.length && subj) {
        pool = Q.filter(function(q){ return q.subject === subj; });
      }
      if (pool.length) startSession({ ids: shuffle(pool).slice(0,20).map(function(q){return q.id;}), title: "考点专练 · " + pts });
      else toastLite("暂无练习题");
    } else if (act === "learn-mark") {
      toastLite("已标记为已学");
    } else if (act === "daily") {
      // #38 统一走 startDaily：按需加载五科 + 草稿恢复 + 有效 id 兜底，避免空态/游离按钮重触发
      await startDaily();
    }
    else if (act === "review-exam") {
      // 当前模拟考已交卷，直接进入逐题回看（解析已在会话中）
      const s = state.session;
      if (!s || !s.exam) return;
      s.i = 0;
      s.sel = s.answers && s.answers[s.q[0].id] != null ? s.answers[s.q[0].id] : null;
      s.submitted = s.q[0].id in s.results;
      s.showExp = true;
      go("practice");
      render();
      window.scrollTo({ top: 0 });
    }
    else if (act === "exam-open") {
      // 从历史记录恢复整卷回看
      const hid = t.getAttribute("data-id");
      const rec = (state.history || []).find(function (h) { return h.id === hid; });
      if (!rec || !Array.isArray(rec.ids) || !rec.ids.length) { toastLite("该记录缺少题目快照，无法回看"); return; }
      const qs = rec.ids.map(qById).filter(Boolean);
      if (!qs.length) { toastLite("题库已更新，该记录中的题目已不存在，无法回看"); return; }
      const examPlan = rec.exam && rec.exam.planId ? (D.EXAM_PLANS || {})[rec.exam.planId] : null;
      stopExamTimer();
      state.session = {
        title: rec.title || "模拟考回看",
        q: qs,
        i: 0,
        sel: rec.answers && rec.answers[qs[0].id] != null ? rec.answers[qs[0].id] : null,
        submitted: qs[0].id in (rec.results || {}),
        results: rec.results || {},
        scores: rec.scores || null,
        answers: rec.answers || null,
        flags: {},
        showExp: true,
        start: rec.at || Date.now(),
        end: null,
        exam: rec.exam ? {
          planId: rec.exam.planId || null,
          plan: examPlan || null,
          scoreOf: rec.exam.scoreOf || null,
          sectionOf: rec.exam.sectionOf || null
        } : null,
        examSubmitted: true,
        lastSeenAt: Date.now(),
        ordered: false,
        daily: false
      };
      saveSession();
      go("practice");
      render();
      window.scrollTo({ top: 0 });
    }
    else if (act === "due") {
      if (!dueCount()) { toastLite("今天没有到期的错题，到期会自动出现"); return; }
      startSession({ dueOnly: true, onlyWrong: true, limit: 15, title: "到期错题" });
    }
    else if (act === "practice-wrong-all") {
      const ids = Object.keys(state.wrong).filter(function (id) { return qById(id); });
      if (!ids.length) { toastLite("暂无错题"); return; }
      const shuffled = shuffle(ids);
      startSession({ ids: shuffled, limit: ids.length, title: "全部错题重刷" });
    }
    else if (act === "practice-fav") {
      const ids = Object.keys(state.fav).filter(function (id) { return state.fav[id] && qById(id); });
      if (!ids.length) { toastLite("暂无收藏题"); return; }
      const shuffled = shuffle(ids);
      startSession({ ids: shuffled, limit: ids.length, title: "收藏题练习" });
    }
    else if (act === "last") {
      if (restoreSession()) { go("practice"); render(); return; }
      const last = state.last;
      if (last && last.subject && SUBJ[last.subject]) startSession({ subject: last.subject, limit: 12, title: "继续 " + last.subject });
      else startSession({ limit: 12, title: "综合练习" });
    } else if (act === "weak") {
      if (!state.attempts || !state.attempts.length) { toastLite("先做几道题再来找薄弱考点"); return; }
      startSession({ mode: "weak", limit: 12, title: "薄弱强化" });
    }
    else if (act === "subject") {
      var sn = t.getAttribute("data-name");
      go("subject/" + encodeURIComponent(sn));
      ensureSubjectBank(sn);
    }
    else if (act === "subject-retry") {
      var rn = t.getAttribute("data-name");
      state._bankError = state._bankError || {};
      state._bankLoading = state._bankLoading || {};
      state._bankError[rn] = false;
      state._bankLoading[rn] = false;
      ensureSubjectBank(rn);
    }
    else if (act === "extra-go") openExtra(t.getAttribute("data-name"));
    else if (act === "essay-mode") {
      state.extra = state.extra || {};
      state.extra.essayMode = t.getAttribute("data-v");
      render();
    }
    else if (act === "reading-toggle") {
      if (state.reading) state.reading.showPassage = !state.reading.showPassage;
      render();
    }
    else if (act === "reading-pick") {
      const R = state.reading;
      const r = window.EN_EXTRA.readings.find((x) => x.id === R.id);
      const q = r.questions[R.i];
      R.sel[q.id] = t.getAttribute("data-opt");
      render();
    }
    else if (act === "reading-submit") {
      const R = state.reading;
      const r = window.EN_EXTRA.readings.find((x) => x.id === R.id);
      const q = r.questions[R.i];
      const ai = q.answer.charCodeAt(0) - 65;
      const ansText = q.options[ai];
      const ok = R.sel[q.id] === ansText;
      R.submitted[q.id] = true;
      R.results[q.id] = ok;
      render();
    }
    else if (act === "reading-nav") {
      const v = t.getAttribute("data-v");
      const R = state.reading;
      const r = window.EN_EXTRA.readings.find((x) => x.id === R.id);
      if (v === "prev" && R.i > 0) R.i--;
      if (v === "next" && R.i < r.questions.length - 1) R.i++;
      window.scrollTo(0, 0);
      render();
      setTimeout(() => window.scrollTo(0, 0), 50);
    }
    else if (act === "chapter") {
      const k = state.filters.kind;
      const fk = k && k.length === 1 ? (k[0] === "客观题" ? "obj" : "subj") : undefined;
      startSession({ chapter: t.getAttribute("data-id"), limit: 15, title: "章节练习", filterKind: fk });
    }
    else if (act === "seq-practice") {
      var subjName = t.getAttribute("data-name");
      if (!window.isSubjectBankLoaded || !window.isSubjectBankLoaded(subjName)) {
        toast("正在加载题库…", 2000);
        try {
          await window.loadSubjectBank(subjName);
          D = window.STUDY_DATA || {};
          Q = buildQ(D);
          Q_BY_ID = new Map(Q.map(function (q) { return [q.id, q]; }));
          _subjTotalCache = null;
        } catch (e) {
          toast("题库加载失败，请刷新重试");
          return;
        }
      }
      var _k = state.filters.kind;
      var _fk = _k && _k.length === 1 ? (_k[0] === "客观题" ? "obj" : "subj") : undefined;
      startSession({ subject: subjName, limit: 20, title: "顺序练习", ordered: true, filterKind: _fk });
    }
    else if (act === "seq-obj") {
      const name = t.getAttribute("data-name");
      startSession({ subject: name, limit: 20, title: name + " · 客观题", filterKind: "obj", ordered: true });
    } else if (act === "seq-subj") {
      const name = t.getAttribute("data-name");
      startSession({ subject: name, limit: 15, title: name + " · 主观题", filterKind: "subj", ordered: true });
    }
    else if (act === "filter") {
      const kind = t.getAttribute("data-kind");
      const val = t.getAttribute("data-val");
      if (!Array.isArray(state.filters[kind])) state.filters = normalizeFilters(state.filters);
      const arr = state.filters[kind];
      const i = arr.indexOf(val);
      if (i >= 0) arr.splice(i, 1);
      else arr.push(val);
      save("gxzsb.filters", state.filters);
      render();
    } else if (act === "clear-filter") {
      state.filters = { diff: [], type: [], status: [], kind: [] };
      save("gxzsb.filters", state.filters);
      render();
    } else if (act === "pick") {
      const s = state.session;
      if (!s || s.submitted) return;
      const q = s.q[s.i];
      if (q.type === "reading") {
        // 阅读题：多子题分别选，不整体render，避免丢失其他子题选择
        const opt = t.getAttribute("data-opt");
        s.sel = opt;
        // 取消同组其他按钮的选中态
        const sqIdx = opt.split("_")[0];
        document.querySelectorAll(`[data-act="pick"][data-opt^="${sqIdx}_"]`).forEach(b => b.classList.remove("is-selected"));
        t.classList.add("is-selected");
        // 按子题持久化选项索引，供模考交卷统一判分与切题/刷新恢复
        s.answers = s.answers || {};
        const parts = opt.split("_");
        const si = parseInt((parts[0] || "").replace("sq", ""), 10);
        const oi = parseInt(parts[1], 10);
        const prev = (s.answers[q.id] && Array.isArray(s.answers[q.id].subs)) ? s.answers[q.id] : { subs: [] };
        if (!Array.isArray(prev.subs)) prev.subs = [];
        if (!Number.isNaN(si) && !Number.isNaN(oi)) prev.subs[si] = oi;
        s.answers[q.id] = prev;
        saveSession();
        return;  // 不render()
      }
      if (!lockAction(180)) return; // 阅读多子题在上方分支已 return（不防抖，避免连点丢子题）；单选/判断仍防连点
      s.sel = t.getAttribute("data-opt");
      saveSession();
      render();
      // P1-L2 练习模式：选完即判，立即出解析
      if (state.practiceMode === "practice") {
        setTimeout(function () { submitQ(); }, 150);
      }
    } else if (act === "toggle-mode") {
      state.practiceMode = state.practiceMode === "practice" ? "test" : "practice";
      save("gxzsb.practiceMode", state.practiceMode);
      toastLite(state.practiceMode === "practice" ? "练习模式：选完即判" : "测试模式：做完统一判分");
      render();
    } else if (act === "submit") {
      if (!lockAction(350)) return;
      submitQ();
    } else if (act === "submit-exam") {
      if (!lockAction(400)) return;
      submitExam(false);
    } else if (act === "self-ok" || act === "self-bad") {
      const s = state.session;
      if (!s || !s.submitted) return;
      const q = s.q[s.i];
      const ok = act === "self-ok";
      const prev = s.results[q.id];
      s.results[q.id] = ok;
      s.scores = s.scores || {};
      s.scores[q.id] = ok ? 1 : 0;
      // 覆盖对错时才纠正错题本，避免与提交时的暂定记录重复计入
      if (prev !== ok) record(q, ok);
      s.selfAssessed = s.selfAssessed || {};
      s.selfAssessed[q.id] = true;
      saveSession();
      render();
    }
    else if (act === "next") { if (!lockAction(200)) return; nextQ(); saveSession(); }
    else if (act === "prev") { if (!lockAction(200)) return; prevQ(); saveSession(); }
    else if (act === "goto") {
      const s = state.session;
      s.answers = s.answers || {};
      // 阅读题 {subs:[]} 与题组填空 {blanks:[]} 是结构化答案，不能用 s.sel 字符串覆盖（与 nextQ/prevQ/doSubmit 口径一致）
      if (s.sel != null && s.q[s.i] && s.q[s.i].type !== "reading" && !s.q[s.i].blanks) s.answers[s.q[s.i].id] = s.sel;
      s.i = +t.getAttribute("data-i");
      s.sel = s.answers[s.q[s.i].id] != null ? s.answers[s.q[s.i].id] : null;
      s.submitted = s.q[s.i].id in s.results;
      s.showExp = false;
      saveSession(); render();
    } else if (act === "toggle-exp") {
      const s = state.session;
      if (!s.submitted) { toastLite("提交后可查看解析"); return; }
      s.showExp = !s.showExp;
      render();
    } else if (act === "fav") {
      const s = state.session;
      const q = s.q[s.i];
      state.fav[q.id] = !state.fav[q.id];
      save(LS.fav, state.fav);
      scheduleSync();
      render();
    }  else if (act === "save-note") {
      const id = t.getAttribute("data-id");
      const box = document.getElementById("noteInput");
      state.notes[id] = box ? box.value : "";
      save(LS.notes, state.notes);
      scheduleSync();
      toastLite("笔记已保存");
    } else if (act === "open-q") startSession({ ids: [t.getAttribute("data-id")], title: "题目精练", limit: 1 });
    else if (act === "exam-history") {
      state.examHistoryPlan = t.getAttribute("data-plan");
      location.hash = "#/exam-history";
    }
    else if (act === "exam-start") {
      // #44 模考列表 → 考前确认页（卷结构/时长档位/草稿继续）
      const pid = t.getAttribute("data-plan");
      location.hash = "#/exam-start/" + encodeURIComponent(pid);
    }
    else if (act === "view-history") {
      const hid = t.getAttribute("data-id");
      const h = (state.history || []).find((x) => x.id === hid);
      if (!h) { toast("记录不存在"); return; }
      const qs = h.ids.map(qById).filter(Boolean);
      if (!qs.length) { toast("题目数据已更新，无法回看"); return; }
      state.session = {
        title: (h.title || "历史回看") + "（历史回看）",
        q: qs,
        i: 0, sel: null, submitted: true,
        results: h.results || {}, scores: h.scores || {},
        flags: {}, showExp: false,
        start: h.at, end: null,
        exam: h.exam || null, examSubmitted: true,
        lastSeenAt: Date.now(), ordered: true, daily: false, reviewMode: true,
      };
      go("practice"); render();
    } else if (act === "exam") {
      const planId = t.getAttribute("data-plan");
      // #43/#44/#47 统一走 buildExamPlan（静态卷 + 文化/全真动态合卷，时长已校准）
      let plan = buildExamPlan(D.EXAM_PLANS || {}, planId);
      if (!plan) { toast("试卷配置加载中，请稍后再试"); return; }
      // V5.2.4 起统一按试卷标准时长开考（不再提供紧凑/不限时档位）；时长仍由 plan.minutes 配置驱动
      const chosenMin = plan.minutes || 0;

      // 按需加载科目题库：检查这套卷需要哪些科目，先加载再组卷
      var neededSubjects = [];
      (plan.sections || []).forEach(function(sec) {
        if (sec.subject && neededSubjects.indexOf(sec.subject) < 0) neededSubjects.push(sec.subject);
      });
      if (plan.subject && neededSubjects.indexOf(plan.subject) < 0) neededSubjects.push(plan.subject);
      // 检查是否所有需要的科目题库都已加载
      var notLoaded = neededSubjects.filter(function(s) { return !window.isSubjectBankLoaded || !window.isSubjectBankLoaded(s); });
      if (notLoaded.length) {
        toast("正在加载题库…", 2000);
        // #45 改 async await：加载完成后重建题库快照并继续本组卷流程，不再用游离按钮 dispatchEvent 重触发（脱离 document 不冒泡，弱网首载会卡死）
        try {
          await Promise.all(notLoaded.map(function(s) { return window.loadSubjectBank(s); }));
          D = window.STUDY_DATA || {};
          Q = buildQ(D);
          Q_BY_ID = new Map(Q.map(function(q) { return [q.id, q]; }));
          _subjTotalCache = null;
        } catch (e) {
          toast("题库加载失败，请刷新重试");
          return;
        }
      }

      // 组卷 - 按大纲章节比例抽题
      const items = [];
      const used = new Set();
      // 排除上次同套卷考过的题，保证每次题目不同（题不够时自动回退）
      const lastExam = (state.history || []).find((h) => h.exam && h.exam.planId === planId);
      if (lastExam && lastExam.ids) lastExam.ids.forEach((id) => used.add(id));
      // V5.3.7 #28：默认严格维持 PR#20 软降级基线（排除 examExclude）；
      // 仅当 english-full vocab section 历史正确率达标且策略开启时，外层动态放宽纯词汇标签题（vocabRelaxIdSet）。
      const vocabDecision = decideVocabExamPolicy();
      const vocabRelax = vocabRelaxIdSet(planId, vocabDecision);
      const pool = Q.filter((q) => !q.examExclude || vocabRelax.has(q.id));

      // 按章节均匀分配：每类题型的题目从各章节均匀抽
      const pickBalanced = (filterFn, n) => {
        const candidates = pool.filter(filterFn);
        // 按chapter分组
        const byCh = {};
        candidates.forEach((q) => {
          const c = q.chapter || "other";
          if (!byCh[c]) byCh[c] = [];
          byCh[c].push(q);
        });
        // shuffle 返回新数组（不原地改），必须回写 byCh[c]，否则组内顺序不变、每次组卷完全相同
        Object.keys(byCh).forEach((c) => { byCh[c] = shuffle(byCh[c]); });
        const chapters = Object.keys(byCh);
        const picked = [];
        let idx = 0;
        while (picked.length < n && chapters.length) {
          const ch = chapters[idx % chapters.length];
          const arr = byCh[ch];
          while (arr.length && used.has(arr[0].id)) arr.shift();
          if (arr.length) {
            const q = arr.shift();
            picked.push(q);
            used.add(q.id);
          } else {
            chapters.splice(chapters.indexOf(ch), 1);
          }
          idx++;
        }
        // 题量不够：回退，不再排除上次考题
        if (picked.length < n && lastExam && lastExam.ids) {
          lastExam.ids.forEach((id) => used.delete(id));
          Object.keys(byCh).forEach((c) => { byCh[c] = shuffle(byCh[c]); });
          const ch2 = Object.keys(byCh);
          let i2 = 0;
          while (picked.length < n && ch2.length) {
            const ch = ch2[i2 % ch2.length];
            const arr = byCh[ch];
            while (arr.length && used.has(arr[0].id)) arr.shift();
            if (arr.length) {
              const q = arr.shift();
              picked.push(q);
              used.add(q.id);
            } else {
              ch2.splice(ch2.indexOf(ch), 1);
            }
            i2++;
          }
        }
        return picked;
      };

      if (plan.bySubject) {
        plan.sections.forEach((sec) => {
          sec.mix.forEach((m) => {
            pickBalanced((q) => q.subject === sec.subject && q.type === m.type, m.n).forEach((q) => {
              items.push({ id: q.id, score: m.each, sectionKey: sec.key, sectionLabel: sec.label });
            });
          });
        });
      } else {
        // 该科目 fill 池是否为“多空填空组”（英语 fill 带 q.blanks）；数学/专业卷 fill 为单空 q.answer，
        // 不应被 blanks 条件误伤。仅当池内确有 blanks 组题时才要求 blanks，保持英语卷既有抽题行为。
        const fillHasBlanks = pool.some((q) => q.subject === plan.subject && q.type === "fill"
          && Array.isArray(q.blanks) && q.blanks.length > 0);
        plan.sections.forEach((sec) => {
          // 防御性过滤：阅读大题必须含 subQuestions；英语多空填空组必须含 blanks，避免类型错配抽入异类
          const typeOk = (q) => q.type === sec.type && q.subject === plan.subject
            && (sec.key !== "read" || (Array.isArray(q.subQuestions) && q.subQuestions.length > 0))
            && (sec.key !== "fill" || !fillHasBlanks || (Array.isArray(q.blanks) && q.blanks.length > 0));
          pickBalanced(typeOk, sec.n).forEach((q) => {
            items.push({ id: q.id, score: sec.each, sectionKey: sec.key, sectionLabel: sec.label });
          });
        });
      }
      // 组卷为空：绝不进入空考试会话（否则做题页显示「没有可练习的题目」，用户误以为卷没题）。
      // 常见原因：科目题库尚未加载完成 / 题库数据异常；给出可操作提示并停留在考前页，允许重试。
      if (!items.length) {
        console.error("[gxzsb] 模考组卷为空", { planId: planId, subjects: neededSubjects, loaded: neededSubjects.map((s) => !window.isSubjectBankLoaded || window.isSubjectBankLoaded(s)) });
        toastLite("试卷题目加载失败，请确认题库已加载后重试（可下拉刷新页面）", 4200);
        return;
      }
      startSession({
        ids: items.map((x) => x.id),
        title: plan.title,
        minutes: chosenMin,
        exam: {
          planId: planId,
          plan,
          scoreOf: Object.fromEntries(items.map((x) => [x.id, x.score])),
          sectionOf: Object.fromEntries(items.map((x) => [x.id, x])),
        },
      });
    } else if (act === "exam-resume") {
      // #46 从模考列表/考前页继续未完成考试：内存会话优先（含暂停冻结的剩余时间），否则从草稿恢复
      const pid = t.getAttribute("data-plan");
      const s0 = state.session;
      if (s0 && s0.exam && !s0.examSubmitted && s0.exam.planId === pid) {
        if (s0.pausedRemainMs > 0) { s0.end = Date.now() + s0.pausedRemainMs; s0.pausedRemainMs = null; saveSession(); }
        ensureExamTimer();
        go("practice"); render();
        return;
      }
      if (restoreSession() && state.session && state.session.exam && state.session.exam.planId === pid) {
        ensureExamTimer();
        go("practice"); render();
        return;
      }
      toastLite("未找到可继续的考试");
    } else if (act === "by-reason") {
      const r = t.getAttribute("data-r");
      const ids = Object.keys(state.wrong).filter((id) => state.wrong[id].reason === r);
      if (ids.length) startSession({ ids, limit: 10, title: "按错因补练" });
      else { toastLite("暂无该错因的错题"); }
    } else if (act === "set-reason") {
      const id = t.getAttribute("data-id");
      const r = t.getAttribute("data-r");
      setWrongReason(id, r);
      render();
    } else if (act === "clear-wrong") {
      // 按当前筛选（科目/错误次数）清空；无筛选时清空全部
      const subjFilter = state.wrongSubj || "all";
      const nFilter = state.wrongNFilter || 0;
      const ids = Object.keys(state.wrong).filter(function (id) {
        const q = qById(id);
        if (!q) return false;
        if (state.wrong[id].mastered) return false; // 已掌握的不随筛选删除
        if (subjFilter !== "all" && q.subject !== subjFilter) return false;
        if (nFilter && (state.wrong[id].n || 1) < nFilter) return false;
        return true;
      });
      const scoped = subjFilter !== "all" || nFilter;
      if (!ids.length) { toastLite(scoped ? "当前筛选下没有错题" : "错题本是空的"); return; }
      confirmModal(
        scoped ? "清空筛选错题" : "清空错题本",
        (scoped ? "确定清空当前筛选的 " + ids.length + " 道错题？" : "确定清空全部 " + ids.length + " 道错题？") + "此操作不可撤销。",
        function () {
          ids.forEach(function (id) { delete state.wrong[id]; });
          save(LS.wrong, state.wrong);
          scheduleSync();
          toastLite("已清空 " + ids.length + " 道错题");
          render();
        }
      );
    } else if (act === "show-shortcuts") {
      openModal({
        title: "答题快捷键",
        html:
          '<div class="shortcut-list">' +
          "<p>1–4 / A–D：选择选项</p>" +
          "<p>Enter：提交答案 / 下一题</p>" +
          "<p>← →：上一题 / 下一题</p>" +
          "<p>Esc：关闭弹窗</p>" +
          "</div>",
        okText: "知道了",
        hideCancel: true,
      });
    } else if (act === "copy-exp") {
      const s = state.session;
      const q = s && s.q[s.i];
      if (!q) return;
      const exp = ensureExplain(q) || q.analysis || "";
      const txt =
        "【题目】" + String(q.stem || "") + "\n" +
        "【答案】" + String(Array.isArray(q.answer) ? q.answer.join(" / ") : q.answer || "") + "\n" +
        "【解析】\n" + String(exp).replace(/frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function () {
          toastLite("解析已复制");
        }).catch(function () {
          fallbackCopy(txt);
        });
      } else {
        fallbackCopy(txt);
      }
    } else if (act === "exit-exam") {
      const s = state.session;
      if (!s || !s.exam || s.examSubmitted) { go("mock"); render(); return; }
      confirmModal("放弃本场模拟考", "考试尚未交卷。放弃后本场不计成绩，草稿也会清除。确定放弃？", function () {
        // 与文案一致：放弃本场，不写入考试历史
        s.end = null;
        s.examSubmitted = true;
        s.abandoned = true;
        try { localStorage.removeItem("gxzsb.session"); } catch(e) {}
        go("mock");
        render();
        toastLite("已放弃本场模拟考");
      });
    } else if (act === "pause-exam") {
      const s = state.session;
      if (!s || !s.exam || s.examSubmitted) return;
      // #46 真正冻结倒计时：记录剩余毫秒并清空绝对截止时间，避免离开页面期间时间照走、恢复即超时自动交卷
      const remain = examRemainMs();
      if (remain != null && remain > 0) s.pausedRemainMs = remain;
      s.end = null;
      saveSession();
      stopExamTimer();
      toastLite("已暂停，剩余时间已保留，可在「模拟考」页继续");
      go("mock");
      render();
    } else if (act === "wrong-tab") {
      state.wrongTab = t.getAttribute("data-v");
      state.wrongPage = 1;
      render();
    } else if (act === "wrong-more") {
      state.wrongPage = (state.wrongPage || 1) + 1;
      render();
    } else if (act === "school-city") {
      state.schoolCity = t.getAttribute("data-v");
      var _sy = window.scrollY;
      render();
      window.scrollTo(0, _sy);
      requestAnimationFrame(() => window.scrollTo(0, _sy));
      setTimeout(() => window.scrollTo(0, _sy), 80);
    } else if (act === "school-year") {
      state.schoolYear = t.getAttribute("data-v");
      render();
      window.scrollTo(0, 0);
    } else if (act === "schools-filter") {
      state[t.getAttribute("data-f")] = t.getAttribute("data-v");
      var _sy = window.scrollY;
      render();
      window.scrollTo(0, _sy);
      requestAnimationFrame(() => window.scrollTo(0, _sy));
      setTimeout(() => window.scrollTo(0, _sy), 80);
    } else if (act === "school-major") {
      const sn = t.getAttribute("data-school");
      const mj = t.getAttribute("data-major");
      if (state.schoolMajor && state.schoolMajor.school === sn && state.schoolMajor.major === mj) {
        state.schoolMajor = null;
      } else {
        state.schoolMajor = { school: sn, major: mj };
      }
      var _sy2 = window.scrollY;
      render();
      window.scrollTo(0, _sy2);
      requestAnimationFrame(() => window.scrollTo(0, _sy2));
      setTimeout(() => window.scrollTo(0, _sy2), 80);
    } else if (act === "school-goto") {
      const href = t.getAttribute("data-href");
      const label = t.getAttribute("data-label") || "学校官网";
      if (href) {
        confirmModal("离开本站", "即将前往「" + label + "」官网，请核对专业信息，以官方发布为准。是否继续？", function () {
          window.open(href, "_blank", "noopener");
        }, { okText: "继续前往" });
      }
    } else if (act === "wrong-subj") {
      state.wrongSubj = t.getAttribute("data-v");
      state.wrongPage = 1;
      render();
    } else if (act === "remove-wrong") {
      const id = t.getAttribute("data-id");
      confirmModal("移出错题本", "确定把这道题移出错题本？", function () {
        delete state.wrong[id];
        save(LS.wrong, state.wrong);
        render();
      });
    } else if (act === "master-wrong") {
      const id = t.getAttribute("data-id");
      const w = state.wrong[id];
      if (!w) return;
      w.mastered = true;
      w.due = Number.MAX_SAFE_INTEGER; // 不再进到期队列
      save(LS.wrong, state.wrong);
      scheduleSync();
      toastLite("已标记为掌握，可在下方「已掌握」区恢复");
      render();
    } else if (act === "unmaster-wrong") {
      const id = t.getAttribute("data-id");
      const w = state.wrong[id];
      if (!w) return;
      w.mastered = false;
      w.due = Date.now(); // 恢复后立即到期，下次就能复习
      save(LS.wrong, state.wrong);
      scheduleSync();
      toastLite("已恢复到待复习队列");
      render();
    } else if (act === "wrong-nfilter") {
      state.wrongNFilter = parseInt(t.getAttribute("data-v"), 10) || 0;
      state.wrongPage = 1;
      render();
    } else if (act === "wrong-mastered-toggle") {
      state.wrongMasteredOpen = !state.wrongMasteredOpen;
      render();
    } else if (act === "wrong-adv-toggle") {
      state.wrongAdvOpen = !state.wrongAdvOpen;
      render();
    } else if (act === "curve") {
      state.forgetCurve = t.getAttribute("data-v") || "mid";
      save("gxzsb.forgetCurve", state.forgetCurve);
      toastLite("遗忘曲线已切换为「" + (FORGET_CURVES[state.forgetCurve] || {}).label + "」档，未来到期题按新节奏排期");
      render();
    } else if (act === "font-size") {
      state.fontSize = t.getAttribute("data-v") || "md";
      save("gxzsb.fontSize", state.fontSize);
      applyFontSize();
      render();
    } else if (act === "toggle-auto-next") {
      state.autoNext = !state.autoNext;
      save("gxzsb.autoNext", state.autoNext);
      toastLite(state.autoNext ? "已开启：提交后自动下一题" : "已关闭：提交后手动点下一题");
      render();
    } else if (act === "export-txt") {
      // P2-1：导出 TXT（题目+答案+解析），错题本/收藏通用；跟随当前科目/次数筛选
      var ids = visibleExportIds();
      if (!ids.length) { toastLite("暂无内容可导出"); return; }
      var lines = ["# gxzsb 导出 · " + (state.wrongTab === "fav" ? "收藏题" : "错题本") + " · 共 " + ids.length + " 题", ""];
      ids.forEach(function(id, i){
        var q = qById(id);
        if (!q) return;
        lines.push((i+1) + ". " + String(q.stem || "").replace(/<[^>]+>/g, ""));
        lines.push("   【科目】" + (q.subject || "") + "  【考点】" + (q.knowledgePoint || ""));
        if (q.options && q.options.length) q.options.forEach(function(o, idx){ lines.push("   " + "ABCD"[idx] + ". " + String(o).replace(/<[^>]+>/g, "")); });
        lines.push("   【答案】" + String(Array.isArray(q.answer) ? q.answer.join(" / ") : (q.answer || "")));
        var exp = ensureExplain(q) || q.analysis || "";
        var expTxt = String(exp)
          .replace(/<[^>]+>/g, "")
          .replace(/frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)");
        lines.push("   【解析】" + expTxt);
        lines.push("");
      });
      var blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "gxzsb-" + (state.wrongTab === "fav" ? "favs" : "wrong") + ".txt";
      document.body.appendChild(a); a.click(); a.remove();
      toastLite("已导出 TXT");
    } else if (act === "export-print") {
      // 打印完整题稿（跟随当前筛选）：题干+选项(正确答案✓)+答案+解析
      doPrintSheet(visibleExportIds(), state.wrongTab === "fav" ? "收藏题" : "错题本");
    } else if (act === "print-q") {
      var sNow = state.session;
      if (sNow && sNow.q && sNow.q[sNow.i]) doPrintSheet([sNow.q[sNow.i].id], "本题");
    } else if (act === "toggle-pwd") {
      var tp = document.getElementById(t.getAttribute("data-target"));
      if (tp) {
        var show = tp.type === "password";
        tp.type = show ? "text" : "password";
        t.textContent = show ? "隐藏" : "显示";
        t.setAttribute("aria-label", show ? "隐藏密码" : "显示密码");
      }
    } else if (act === "switch-login") {
      state.loginMode = t.getAttribute("data-mode");
      render();
    } else if (act === "do-login") {
      var em = document.getElementById("loginEmail").value.trim();
      var pw = document.getElementById("loginPwd").value;
      var msg = document.getElementById("loginMsg");
      if (!em || !pw) { msg.textContent = "请输入邮箱和密码"; return; }
      if (!sb) { msg.textContent = "登录组件加载失败，请刷新页面重试"; return; }
      var lockSec = loginLocked();
      if (lockSec > 0) { msg.textContent = "失败次数过多，请 " + lockSec + " 秒后再试"; return; }
      msg.textContent = "登录中...";
      withTimeout(sb.auth.signInWithPassword({ email: em, password: pw }), 15000).then(function(r) {
        if (r && r.error) {
          noteLoginFail();
          var left = loginLocked();
          msg.textContent = r.error.message + (left > 0 ? "（已锁定 " + left + "s）" : "");
          return;
        }
        clearLoginFails();
        state.user = r.data.user;
        try { localStorage.removeItem("gxzsb.guest"); } catch (e) {}
        stopRealtime();
        go("home"); render();
        // P0-2：首次登录且本机有刷题进度时，提示将合并到云端（mergeProgress 以本地为基准，不会覆盖）
        var localAttempts = (state.attempts || []).length;
        if (localAttempts > 0) {
          setTimeout(function () {
            toastLite("已检测到本机 " + localAttempts + " 次刷题记录，正在合并到云端…", 3200);
            pullAndMerge().then(subscribeRealtime);
          }, 300);
        } else {
          pullAndMerge().then(subscribeRealtime);
        }
      }).catch(function (err) {
        if (err && err.message === "timeout") {
          msg.textContent = "登录超时（15s），请检查网络后重试";
        } else {
          noteLoginFail();
          msg.textContent = "登录失败：" + (err && err.message ? err.message : "网络异常");
        }
      });
    } else if (act === "do-register") {
      var em2 = document.getElementById("loginEmail").value.trim();
      var pw2 = document.getElementById("loginPwd").value;
      var pw2b = document.getElementById("loginPwd2");
      var msg2 = document.getElementById("loginMsg");
      if (!em2 || !pw2) { msg2.textContent = "请输入邮箱和密码"; return; }
      if (!sb) { msg2.textContent = "登录组件加载失败，请刷新页面重试"; return; }
      if (pw2.length < 6) { msg2.textContent = "密码至少6位"; return; }
      if (pw2b && pw2b.value !== pw2) { msg2.textContent = "两次输入的密码不一致"; return; }
      msg2.textContent = "注册中...";
      withTimeout(sb.auth.signUp({ email: em2, password: pw2 }), 15000).then(function(r) {
        if (r && r.error) {
          if (String(r.error.message).indexOf("already") >= 0 || String(r.error.message).indexOf("registered") >= 0) {
            msg2.textContent = "该邮箱已注册，请去登录页登录";
          } else {
            msg2.textContent = "注册失败：" + r.error.message;
          }
          return;
        }
        // 新账号隔离：备份并清空本机旧学习数据，避免串号
        backupThenResetLearning();
        // 注册成功，尝试自动登录
        return withTimeout(sb.auth.signInWithPassword({ email: em2, password: pw2 }), 15000).then(function(r2) {
          if (!r2 || r2.error) {
            msg2.textContent = "注册成功！请去登录页登录";
            return;
          }
          state.user = r2.data.user;
          try { localStorage.removeItem("gxzsb.guest"); } catch (e) {}
          stopRealtime();
          msg2.textContent = "注册成功，正在进入...";
          go("home"); render();
          pullAndMerge().then(subscribeRealtime);
        });
      }).catch(function (err) {
        if (err && err.message === "timeout") {
          msg2.textContent = "注册超时（15s），请检查网络后重试；若已注册成功可直接登录";
        } else {
          msg2.textContent = "注册失败：" + (err && err.message ? err.message : "网络异常") + "，可重试";
        }
      });
    } else if (act === "guest") {
      state.user = { isGuest: true };
      try { localStorage.setItem("gxzsb.guest", "1"); } catch (e) {}
      go("home"); render();
    } else if (act === "sync-now") {
      if (!activeUser()) { toastLite("请先登录"); return; }
      pullAndMerge().then(function () {
        if (syncUI.status !== "ok") setSyncStatus("ok");
        toastLite("已同步");
      });
    } else if (act === "set-nick") {
      const cur = load("gxzsb.nick", "专升本备考人");
      const n = prompt("输入昵称：", cur);
      if (n && n.trim()) { save("gxzsb.nick", n.trim()); render(); }
    } else if (act === "export-all") {
      const data = collectExportData(localStorage);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "gxzsb-backup-" + localDayKey() + ".json";
      a.click();
      URL.revokeObjectURL(a.href);
    } else if (act === "import") {
      const inp = document.createElement("input");
      inp.type = "file"; inp.accept = ".json,application/json";
      inp.onchange = function() {
        const f = inp.files[0]; if (!f) return;
        const r = new FileReader();
        r.onload = function() {
          let data;
          try {
            data = JSON.parse(r.result);
          } catch(e) {
            toastLite("备份文件不是合法 JSON，请选择正确的 .json 备份");
            return;
          }
          if (!data || typeof data !== "object" || Array.isArray(data)) {
            toastLite("备份文件格式错误：应为 JSON 对象");
            return;
          }
          const picked = filterImportKeys(data);
          const ignored = Object.keys(data).filter(function (k) { return !isImportKey(k); });
          if (!Object.keys(picked).length) {
            toastLite("未找到可导入的 gxzsb.* 数据" + (ignored.length ? "（已忽略非法 key：" + ignored.slice(0, 5).join(", ") + "）" : ""));
            return;
          }
          Object.keys(picked).forEach(function (k) { save(k, picked[k]); });
          toastLite("导入成功！共恢复 " + Object.keys(picked).length + " 项。页面将刷新");
          setTimeout(function(){ location.reload(); }, 1200);
        };
        r.onerror = function() { toastLite("读取备份文件失败"); };
        r.readAsText(f);
      };
      inp.click();
    } else if (act === "theme") {
      state.theme = saveThemeSafe(state.theme === "dark" ? "light" : "dark");
      document.documentElement.setAttribute("data-theme", state.theme);
      // 同步浏览器地址栏 theme-color：深色 #121212，浅色恢复 #F7F8FA（首屏内联脚本只处理了 dark 首帧）
      var _themeMeta = document.querySelector('meta[name="theme-color"]');
      if (_themeMeta) _themeMeta.setAttribute("content", state.theme === "dark" ? "#121212" : "#F7F8FA");
    } else if (act === "logout") {
      stopRealtime();
      if (sb) sb.auth.signOut();
      state.user = null;
      try { localStorage.removeItem("gxzsb.guest"); } catch (e) {}
      // 退出登录 ≠ 清数据：保留本机学习记录，仅回登录页并隐藏侧栏/底栏
      hideNav();
      go("login"); render();
    } else if (act === "reset-study") {
      confirmModal("重置学习记录", "做题/错题/收藏/笔记/打卡将清空，并同步到已登录的其它设备；主题与登录状态保留。", function () {
        const resetAt = resetLearningData();
        if (activeUser()) {
          // 立即推送空学习数据 + resetAt，手机等设备下次拉取会清空而不是合并回旧数据
          pushProgress(emptyStudyPayload(resetAt, load("gxzsb.nick", null)));
        }
        toastLite("学习记录已重置（已登录设备将自动同步）");
        render();
      }, { okText: "重置" });
    } else if (act === "clear") {
      confirmModal("清除本机全部数据", "含主题、备份与学习记录；登录会话也会结束；若已登录将同步清空云端进度。此操作不可撤销。", function () {
        const u = activeUser();
        try {
          Object.keys(localStorage).forEach((k) => {
            if (k.indexOf("gxzsb") === 0) localStorage.removeItem(k);
          });
        } catch (e) {}
        const clearCloud = u && sb
          ? sb.from("progress").delete().eq("user_id", u.id).then(function () {
              return sb.auth.signOut();
            }).catch(function () { return sb.auth.signOut(); })
          : (sb ? sb.auth.signOut() : Promise.resolve());
        Promise.resolve(clearCloud).finally(function () {
          state.user = null;
          location.reload();
        });
      }, { okText: "全部清除" });
    } else if (act === "report") go("report");
    else if (act === "exam-info") go("exam-info");
    else if (act === "ai-deepseek" || act === "ai-doubao" || act === "ai-copy") {
      const qq = qById(t.getAttribute("data-id")) || (state.session && state.session.q[state.session.i]);
      if (!qq) return;
      const prompt = buildAiPrompt(qq);
      if (act === "ai-copy" || true) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(prompt).then(function () {
            toastLite("题目已复制");
          }).catch(function () {
            fallbackCopy(prompt);
          });
        } else {
          fallbackCopy(prompt);
        }
      }
      if (act === "ai-deepseek") {
        window.open("https://chat.deepseek.com/", "_blank", "noopener");
        toastLite("题目已复制，粘贴到对话框发送即可");
      } else if (act === "ai-doubao") {
        window.open("https://www.doubao.com/chat/", "_blank", "noopener");
        toastLite("题目已复制，粘贴到对话框发送即可");
      } else {
        toastLite("题目与解析提示词已复制");
      }
    } else if (act === "share-q") {
      const qq = qById(t.getAttribute("data-id")) || (state.session && state.session.q[state.session.i]);
      if (!qq) return;
      const shareText = buildAiPrompt(qq);
      if (navigator.share) {
        navigator.share({ title: "专升本刷题", text: shareText }).catch(function(){});
      } else {
        // 不支持原生分享时回退到复制
        if (navigator.clipboard) navigator.clipboard.writeText(shareText);
        toastLite("已复制题目，可粘贴到微信/QQ分享");
      }
    } else if (act === "goto-formula") {
      state.formulaTab = t.getAttribute("data-subj") || "高等数学";
      go("formula");
      render();
    } else if (act === "prac-point") {
      startSession({ point: t.getAttribute("data-p"), limit: 10, title: "考点专练" });
    } else if (act === "formula-practice") {
      const fb = t.getAttribute("data-batch");
      runFormulaPractice(t.getAttribute("data-subj") || "", t.getAttribute("data-name") || "", fb == null || fb === "" ? null : parseInt(fb, 10));
    } else if (act === "formula-next-batch") {
      // V5.3.5 报告页「练下一批」：不传显式批次，由 runFormulaPractice 读 state.formulaBatch 记忆的下一批，
      // 末批后内部取模回 0 循环；与公式卡按钮共用同一套切批/持久化/兜底逻辑。
      runFormulaPractice(t.getAttribute("data-subj") || "", t.getAttribute("data-name") || "", null);
    } else if (act === "formula-toggle") {
      const card = t.closest(".f-card");
      const pv = card ? card.querySelector(".f-link-preview") : null;
      if (pv) {
        const hidden = pv.classList.toggle("hidden");
        const arrow = t.querySelector(".f-link-arrow");
        if (arrow) arrow.textContent = hidden ? "▾" : "▴";
        t.setAttribute("aria-expanded", hidden ? "false" : "true");
      }
    } else if (act === "formula-q") {
      const fid = t.getAttribute("data-id");
      if (fid) startSession({ ids: [fid], title: "公式关联题" });
    } else if (act === "formula-only") {
      state.formulaOnly = !state.formulaOnly;
      applyFormulaOnlyFilter();
    } else if (act === "weak-practice") {
      startSession({ point: t.getAttribute("data-p"), limit: 10, title: "薄弱点专练" });
    } else if (act === "fgroup") {
      state.formulaGroup = t.getAttribute("data-v") || "public";
      state.formulaTab = state.formulaGroup === "major" ? "电工电子技术基础" : "高等数学";
      state.formulaGroupSel = -1;
      render();
    } else if (act === "ftab") {
      state.formulaTab = t.getAttribute("data-v");
      state.formulaGroupSel = -1;
      render();
    } else if (act === "fnav") {
      state.formulaGroupSel = parseInt(t.getAttribute("data-gi"), 10);
      // 只换列表内容，导航条不重建不闪；高亮当前 chip
      document.querySelectorAll(".fnav-chip").forEach(function (c) {
        c.classList.toggle("is-active", parseInt(c.getAttribute("data-gi"), 10) === state.formulaGroupSel);
      });
      var fl = document.getElementById("fList");
      if (fl) fl.innerHTML = buildFListHTML(state.formulaTab);
      applyFormulaOnlyFilter();
      var fq = document.getElementById("fq");
      if (fq && fq.value) fq.dispatchEvent(new Event("input"));
      window.scrollTo({ top: 0, behavior: "auto" });
    } else if (act === "wb-start-new") {
      state.wbLearn = null;
      go("word-learn");
      render();
    } else if (act === "wb-reload") {
      window.__wbLoadFail = 0;
      render();
    } else if (act === "wb-set-goal") {
      window.WORDS.setDailyGoal(parseInt(t.getAttribute("data-v")));
      render();
    } else if (act === "wb-list-more") {
      state.wbListPage = (state.wbListPage || 1) + 1;
      // 直接动态追加，不重新渲染整个页面
      var all = window.WORDS.WORDS;
      var q = state.wbSearch || "";
      var pageSize = 100;
      var pageNo = state.wbListPage || 1;
      var list;
      if (q) {
        list = window.WORDS.searchWords(q);
      } else if (state.wbLetter && state.wbLetter !== 'all') {
        list = all.filter(function(w){ return w.letter === state.wbLetter.toUpperCase(); });
      } else {
        list = all;
      }
      var start = (pageNo - 1) * pageSize;
      var end = pageNo * pageSize;
      var newItems = list.slice(start, end);
      var hasMore = list.length > end;
      // 追加到列表
      var listEl = document.querySelector('.wb-word-list');
      if (listEl) {
        var html = newItems.map(function(w){
          var isGram = w.letter === '#' || w.cat === 'gram';
          return '<div class="wb-word-item' + (isGram ? ' is-gram' : '') + '">' +
            '<span class="wb-w">' + esc(w.w) + '</span>' +
            '<span class="wb-ph">' + (isGram ? '' : '/' + esc(w.ph) + '/') + '</span>' +
            '<span class="wb-ps">' + esc(w.pos) + '</span>' +
            '<span class="wb-mean">' + esc(w.m) + '</span>' +
            (w.cat && w.cat !== '核心词汇' ? '<span class="wb-cat" style="font-size:10px;color:var(--text-sub);margin-left:auto;flex-shrink:0">' + esc(w.cat) + '</span>' : '') +
            '</div>';
        }).join('');
        listEl.insertAdjacentHTML('beforeend', html);
      }
      // 更新计数
      var countEl = document.querySelector('.wb-count');
      if (countEl) countEl.textContent = list.length + ' 个词' + (q ? '' : ' · 已显示 ' + Math.min(end, list.length));
      // 更新按钮
      var btn = document.querySelector('[data-act="wb-list-more"]');
      if (btn) {
        if (hasMore) {
          btn.textContent = '加载更多（已显示 ' + Math.min(end, list.length) + ' / ' + list.length + '）';
        } else {
          btn.style.display = 'none';
        }
      }
    } else if (act === "wb-flip") {
      if (state.wbLearn) { state.wbLearn.flipped = !state.wbLearn.flipped; render(); }
    } else if (act === "wb-card-touch") {
      if (!state.wbLearn) return;
      // 点击卡片 = 显示释义（如果还没显示的话）
      if (!state.wbLearn.shown) {
        state.wbLearn.shown = true;
        render();
      }
    } else if (act === "wb-show-meaning") {
      if (state.wbLearn) { state.wbLearn.shown = true; render(); }
    } else if (act === "wb-prev") {
      if (state.wbLearn && state.wbLearn.i > 0) { state.wbLearn.i--; state.wbLearn.shown = false; render(); }
    } else if (act === "wb-flip-review") {
      if (state.wbReview) { state.wbReview.flipped = !state.wbReview.flipped; render(); }
    } else if (act === "wb-mark") {
      if (!state.wbLearn) return;
      var w = state.wbLearn.list[state.wbLearn.i];
      var q = parseInt(t.getAttribute("data-v"));
      window.WORDS.markWord(w.id, q);
      // 收集不认识和模糊的词，用于极速复习
      if (q <= 2 && state.wbLearn.round === 1) {
        state.wbLearn.wrongList.push(w);
      }
      state.wbLearn.i++;
      state.wbLearn.shown = false;
      render();
      // 自动发音下一个单词
      try {
        var nextW = state.wbLearn.list[state.wbLearn.i];
        if (nextW) {
          setTimeout(function() {
            try {
              if (window.speechSynthesis) window.speechSynthesis.cancel();
              var au = new Audio("https://dict.youdao.com/dictvoice?audio=" + encodeURIComponent(nextW.w) + "&type=2");
              au.play().catch(function(){});
            } catch(e){}
          }, 200);
        }
      } catch(e){}
    } else if (act === "wb-mark-review") {
      if (!state.wbReview) return;
      var w2 = state.wbReview.list[state.wbReview.i];
      var q2 = parseInt(t.getAttribute("data-v"));
      window.WORDS.markWord(w2.id, q2);
      state.wbReview.i++;
      state.wbReview.flipped = false;
      render();
    } else if (act === "wb-speak") {
      var word = t.getAttribute("data-word");
      try {
        if (window.speechSynthesis) window.speechSynthesis.cancel();
        var au = new Audio("https://dict.youdao.com/dictvoice?audio=" + encodeURIComponent(word) + "&type=2");
        au.play().catch(function(){});
      } catch(e) {}
    } else if (act === "wb-start-quiz") {
      var mode = t.getAttribute("data-mode");
      var goal3 = window.WORDS.getDailyGoal();
      var newWords3 = window.WORDS.getNewWords(goal3);
      var due3 = window.WORDS.getDueReview();
      var pool3 = newWords3.concat(due3.slice(0, 10));
      if (pool3.length === 0) pool3 = window.WORDS.WORDS.slice(0, 20);
      var quizzes3;
      if (mode === 'meaning') quizzes3 = pool3.map(function(w){ return window.WORDS.genMeaningQuiz(w); });
      else if (mode === 'word') quizzes3 = pool3.map(function(w){ return window.WORDS.genWordQuiz(w); });
      else if (mode === 'spell') quizzes3 = pool3.map(function(w){ return window.WORDS.genSpellQuiz(w); });
      else quizzes3 = window.WORDS.genMixedQuiz(pool3);
      state.wbQuiz = { list: quizzes3, i: 0, correct: 0, showAnswer: false, selected: null, lastCorrect: false };
      go("word-quiz");
      render();
    } else if (act === "wb-quiz-answer") {
      if (!state.wbQuiz || state.wbQuiz.showAnswer) return;
      var sel = t.getAttribute("data-v");
      var curQ = state.wbQuiz.list[state.wbQuiz.i];
      state.wbQuiz.selected = sel;
      state.wbQuiz.showAnswer = true;
      if (sel === curQ.answer) {
        state.wbQuiz.correct++;
        state.wbQuiz.lastCorrect = true;
        window.WORDS.markWord(curQ.word.id, true);
      } else {
        state.wbQuiz.lastCorrect = false;
        window.WORDS.markWord(curQ.word.id, false);
      }
      render();
    } else if (act === "wb-spell-submit") {
      if (!state.wbQuiz) return;
      var inp = document.getElementById("wbSpellInput");
      var val = inp ? inp.value.trim().toLowerCase() : "";
      var curQ2 = state.wbQuiz.list[state.wbQuiz.i];
      state.wbQuiz.showAnswer = true;
      if (val === curQ2.answer.toLowerCase()) {
        state.wbQuiz.correct++;
        state.wbQuiz.lastCorrect = true;
        window.WORDS.markWord(curQ2.word.id, true);
      } else {
        state.wbQuiz.lastCorrect = false;
        window.WORDS.markWord(curQ2.word.id, false);
      }
      render();
    } else if (act === "wb-quiz-next") {
      if (!state.wbQuiz) return;
      state.wbQuiz.i++;
      state.wbQuiz.showAnswer = false;
      state.wbQuiz.selected = null;
      render();
    } else if (act === "copy") {
      const txt = t.getAttribute("data-t");
      if (navigator.clipboard) {
        navigator.clipboard.writeText(txt);
        t.textContent = "已复制";
        setTimeout(() => (t.textContent = "复制"), 1000);
      }
    }
  });

  // 顶部按钮安全绑定（元素不存在时跳过，防止白屏）
  if ($("#btnBack")) {
    $("#btnBack").addEventListener("click", () => {
      if (history.length > 1) history.back();
      else go("home");
    });
  }
  if ($("#btnSearch")) $("#btnSearch").addEventListener("click", () => go("search"));
  if ($("#btnTheme")) {
    $("#btnTheme").addEventListener("click", () => {
      state.theme = saveThemeSafe(state.theme === "dark" ? "light" : "dark");
      document.documentElement.setAttribute("data-theme", state.theme);
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const m = document.getElementById("qaModal");
      if (m) { closeModal(); return; }
    }
    if (e.target && /input|textarea/i.test(e.target.tagName)) return;
    const s = state.session;
    if (state.route !== "practice" || !s) return;
    const map = { a: 0, b: 1, c: 2, d: 3, A: 0, B: 1, C: 2, D: 3 };
    const q = s.q[s.i];
    if (e.key >= "1" && e.key <= "4" && !s.submitted) {
      const opt = (q.options || [])[+e.key - 1];
      if (opt) {
        s.sel = opt;
        saveSession();
        render();
      }
    } else if (map[e.key] != null && !s.submitted) {
      const opt = (q.options || [])[map[e.key]];
      if (opt) {
        s.sel = opt;
        saveSession();
        render();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!s.submitted) { submitQ(); }
      else { nextQ(); saveSession(); }
    } else if (e.key === "ArrowRight") { nextQ(); saveSession(); }
    else if (e.key === "ArrowLeft") { prevQ(); saveSession(); }
  });

  /* ===== P1-M1 软键盘适配：visualViewport 监听，聚焦时把当前题目滚动到可视区 ===== */
  (function setupSoftKeyboard() {
    if (!window.visualViewport) return;
    var vv = window.visualViewport;
    var scrollTimer = null;
    function onViewportChange() {
      // 键盘高度 = 视口高度 - 视觉视口高度
      var kbH = window.innerHeight - vv.height;
      document.body.style.setProperty("--keyboard-h", kbH + "px");
      var active = document.activeElement;
      if (active && /input|textarea/i.test(active.tagName)) {
        if (scrollTimer) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(function () {
          // 把聚焦元素滚动到视口中部（考虑键盘高度）
          active.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 120);
      }
    }
    vv.addEventListener("resize", _debounce(onViewportChange, 120));
    vv.addEventListener("scroll", _debounce(onViewportChange, 120));
    // 聚焦时主动触发一次
    document.addEventListener("focusin", function (e) {
      if (/input|textarea/i.test(e.target.tagName)) {
        // 软键盘弹出后把输入框滚到可视区中央，避免被键盘遮挡
        setTimeout(function () {
          onViewportChange();
          try {
            var el = e.target;
            var r = el.getBoundingClientRect();
            if (r.bottom > window.innerHeight - 80 || r.top < 60) {
              el.scrollIntoView({ block: "center", behavior: "smooth" });
            }
          } catch (err) {}
        }, 300); // iOS 键盘弹出时机晚于 focus
      }
    });
  })();

  /* ===== P1-M2 手势：做题页左右滑切题；错题/收藏列表长按快捷菜单 ===== */
  (function setupGestures() {
    var touchStartX = 0, touchStartY = 0, touchStartTime = 0, longPressTimer = null, longFired = false;
    document.addEventListener("touchstart", function (e) {
      if (!e.touches.length) return;
      var t = e.touches[0];
      touchStartX = t.clientX;
      touchStartY = t.clientY;
      touchStartTime = Date.now();
      longFired = false;
      // 长按检测：只在错题/收藏列表行上生效
      var row = e.target.closest(".list-row, [data-act='open-q']");
      if (row && state.route === "wrong") {
        if (longPressTimer) clearTimeout(longPressTimer);
        longPressTimer = setTimeout(function () {
          longFired = true;
          if (navigator.vibrate) navigator.vibrate(10);
          var id = row.getAttribute("data-id");
          if (!id) return;
          var w = state.wrong[id];
          if (!w) return;
          if (w.mastered) {
            confirmModal("恢复错题", "把这道题恢复到待复习队列？", function () {
              w.mastered = false; w.due = Date.now();
              save(LS.wrong, state.wrong); scheduleSync();
              toastLite("已恢复到待复习"); render();
            });
          } else {
            confirmModal("标记已掌握", "把这道题标记为已掌握？将从待复习队列移除。", function () {
              w.mastered = true; w.due = Number.MAX_SAFE_INTEGER;
              save(LS.wrong, state.wrong); scheduleSync();
              toastLite("已标记掌握"); render();
            });
          }
        }, 500);
      }
    }, { passive: true });
    document.addEventListener("touchmove", function (e) {
      // 手指移动超过 10px 就取消长按（认为是滚动）
      if (longPressTimer && e.touches.length) {
        var t = e.touches[0];
        if (Math.abs(t.clientX - touchStartX) > 10 || Math.abs(t.clientY - touchStartY) > 10) {
          clearTimeout(longPressTimer); longPressTimer = null;
        }
      }
    }, { passive: true });
    document.addEventListener("touchend", function (e) {
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
      if (longFired) { e.preventDefault(); return; }
      if (!e.changedTouches.length) return;
      var t = e.changedTouches[0];
      var dx = t.clientX - touchStartX;
      var dy = t.clientY - touchStartY;
      var dt = Date.now() - touchStartTime;
      // 左右滑切题：水平 >50px，垂直 <30px，时间 <500ms
      if (state.route !== "practice" || !state.session) return;
      if (Math.abs(dx) < 50 || Math.abs(dy) > 30 || dt > 500) return;
      // 不要在 input 聚焦时切题
      if (document.activeElement && /input|textarea/i.test(document.activeElement.tagName)) return;
      if (dx < 0) { nextQ(); saveSession(); }
      else { prevQ(); saveSession(); }
    });
  })();

  window.addEventListener("hashchange", _debounce(function () { render(); }, 150));
  // 数据后台静默加载完成：重建题库快照并重新渲染（app.js 先于数据就绪注入）
  window.addEventListener("gxzsb:data-ready", function () {
    D = window.STUDY_DATA || {};
    Q = buildQ(D);
    Q_BY_ID = new Map(Q.map((q) => [q.id, q]));
    _subjTotalCache = null;  // 题库加载完，清空科目总数缓存
    restoreSession();
    // 登录页不依赖题库，此时重绘会清空用户正在输入的账号密码；登录成功后会自行 render
    if (state.route !== "login") {
      render();
      ensureExamTimer();
    }
  });
  // 竞态修复：app.js 加载时数据可能已经就绪（boot.js 先加载完），
  // 但 data-ready 事件是在监听器注册前触发的，事件丢了，Q 就一直是空的。
  // 所以初始化时主动检查一次 GXZSB_DATA_READY 标志，如果已就绪就重建 Q。
  if (window.GXZSB_DATA_READY && (!Q || !Q.length)) {
    D = window.STUDY_DATA || {};
    Q = buildQ(D);
    Q_BY_ID = new Map(Q.map((q) => [q.id, q]));
    _subjTotalCache = null;
  }
  document.documentElement.setAttribute("data-theme", state.theme);
  applyFontSize();
  // 密码不落 localStorage（若历史版本写过则清除）
  scrubPasswords();
  // 闲置自动登出：任意交互续期
  ["click", "keydown", "pointerdown", "touchstart"].forEach(function (ev) {
    document.addEventListener(ev, resetIdleTimer, { passive: true });
  });
  resetIdleTimer();
  // 登录/注册表单：在邮箱或密码框按回车，等价于点击提交按钮
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter") return;
    var el = e.target;
    if (el && el.id && /^login(Email|Pwd|Pwd2)$/.test(el.id)) {
      var btn = document.querySelector(".login-submit");
      if (btn) { e.preventDefault(); btn.click(); }
    }
  });
  // 恢复游客模式：曾选择“先逛逛”的用户，刷新后仍保持游客，不再被弹回登录页
  var _guestFlag = isGuestFlag();
  if (_guestFlag) state.user = { isGuest: true };
  // 恢复 Supabase session；SDK 尚未就绪时由 gxzsb:sb-ready 事件触发 restoreAuth
  var _authRestoreStarted = false;
  function restoreAuth() {
    if (!sb || _authRestoreStarted) return;
    _authRestoreStarted = true;
    state.authLoading = true;
    sb.auth.getSession().then(function(res) {
      state.authLoading = false;
      if (res.data && res.data.session) {
        state.user = res.data.session.user;
        pullAndMerge().then(subscribeRealtime);
        render();
        resetIdleTimer();
        maybeResumePractice();
      } else {
        if (!isGuestFlag()) state.user = null;
        // 已停留在登录页时不重绘，避免清空用户正在输入的邮箱/密码；内页则由守卫跳到登录页
        if (state.route !== "login") render();
        resetIdleTimer();
      }
    }).catch(function () {
      state.authLoading = false;
      if (!isGuestFlag()) state.user = null;
      if (state.route !== "login") render();
    });
  }
  if (sb) restoreAuth();
  // 兜底：SDK 长时间未就绪时解除恢复等待，避免本地有令牌的用户一直停在加载页
  setTimeout(function () {
    if (state.authLoading && !state.user) {
      state.authLoading = false;
      render();
    }
  }, 12000);
  // 恢复上次答题：仅在已放行（登录/游客）时自动跳转，避免新用户被登录页拦截时改写 hash
  var restored = restoreSession();
  function canEnterAppNow() {
    return !!state.user || isGuestFlag();
  }
  function maybeResumePractice() {
    if (restored && !location.hash && canEnterAppNow()) {
      location.hash = "#/practice";
    }
  }
  maybeResumePractice();
  render();
  ensureExamTimer();

  // 首次访问自动后台静默预缓存所有题库（首屏渲染完后延迟3秒，不抢首屏资源）
  setTimeout(function() {
    try {
      var cached = localStorage.getItem("gxzsb.offline-precached");
      if (cached === window.V) return; // 当前版本已缓存过，跳过
      if (!window.caches) return;
      // 后台静默下载，不显示进度条
      OFFLINE_FILES.forEach(function(f) {
        fetch(f + "?v=" + window.V, { cache: "force-cache" })
          .then(function(r) { return r.ok ? r.blob() : null; })
          .catch(function() {});
      });
      // 标记为已缓存（即使还没下完，下次刷新不再重复触发）
      localStorage.setItem("gxzsb.offline-precached", window.V);
    } catch(e) {}
  }, 3000);

  // 调试钩子：暴露关键变量用于测试
  window.__debug = { state, Q, getQ: () => Q, render, viewPractice, viewReport, startSession, buildQ, formulaLinks: computeFormulaLinks, getFormulaLink, formulaBatchInfo, runFormulaPractice,
    vocabTagOf, computeVocabSectionStats, decideVocabExamPolicy, vocabRelaxIdSet, loadVocabExamPolicy, persistVocabExamPolicy, vocabPolicyStatusHtml };
})();
