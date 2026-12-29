/* gxzsb boot v361 — 资源加载管理器
   流程：
     ① 首帧品牌加载态；app.js 注入后按登录态渲染：未登录且未主动免登 → 登录页，
        已点「先逛逛」的游客 / 已登录用户 → 首页。
     ② PHASE1 加载登录最小依赖 sb-config → 注入 app.js，登录页立即可操作；supabase SDK 后台异步加载。
     ③ PHASE2 进入主界面后后台静默加载题库数据脚本 → 就绪后置 GXZSB_DATA_READY=true
               并派发 gxzsb:data-ready，app.js 据此重建题库快照并重渲染。
   失败：必选脚本失败给出重试卡片；supabase 失败仅降级登录，不阻塞主流程（仍可免登进入）。 */
(function () {
  "use strict";

  var V = "5.3.27";          // 与 index.html 的版本号保持一致
  try { window.V = V; } catch (e) {}

  /* 自动刷新：仅当版本号比本地记录的新时刷新一次（避免旧缓存反复刷新死循环） */
  try {
    var lastV = localStorage.getItem('gxzsb.lastV') || '0.0.0';
    // 版本号比较：只有 V > lastV 才刷新（防止旧缓存和本地新版本号不匹配时反复刷新）
    function verGt(a, b) {
      var pa = a.split('.'), pb = b.split('.');
      for (var i = 0; i < 3; i++) {
        var na = parseInt(pa[i]) || 0, nb = parseInt(pb[i]) || 0;
        if (na > nb) return true;
        if (na < nb) return false;
      }
      return false;
    }
    if (verGt(V, lastV)) {
      localStorage.setItem('gxzsb.lastV', V);
      location.reload();
      return;
    }
  } catch (e) {}

  var TIMEOUT = 30000;    // 单个脚本加载超时（毫秒），30s 避免慢网误杀
  var MAX_RETRY = 1;      // 失败自动重试次数

  /* 登录所需最小依赖（先加载，注入 app.js 后登录页立即可操作） */
  var AUTH_SCRIPTS = [
    { src: "vendor/supabase.min.js", required: false, label: "登录组件", verify: "" },
    { src: "sb-config.js",           required: true,  label: "配置",     verify: "SB_CONFIG" }
  ];
  /* 题库等大数据脚本：登录后后台静默加载 */
  var DATA_SCRIPTS = [
    { src: "all-bank.js",        required: true, label: "题库概览", verify: "STUDY_DATA" },
    { src: "all-learn.js",       required: true, label: "考点精讲", verify: "STUDY_DATA" },
    { src: "learn-book-2027.js", required: true, label: "学习手册", verify: "STUDY_DATA" },
    { src: "formula-book.js",    required: true, label: "公式书",   verify: "STUDY_DATA" },
    { src: "wordbook.js",        required: true, label: "单词书",   verify: "WORDS" },
    { src: "kp-detail.js",       required: true, label: "考点详解", verify: "KP_DETAIL" },
    { src: "syllabus.js",        required: true, label: "考纲",     verify: "SYLLABUS" },
    { src: "syllabus-sample.js", required: true, label: "样卷",     verify: "STUDY_DATA" },
    { src: "exam-plans-v2.js",   required: true, label: "考纲卷",   verify: "STUDY_DATA" }
  ];

  /* 科目题库按需加载：点进哪个科目才下载哪个科目的题目 */
  var SUBJECT_BANK_MAP = {
    "高等数学": "math-bank.js",
    "英语": "english-bank.js",
    "电工电子技术基础": "ee-bank.js",
    "C语言程序设计": "c-bank.js",
    "计算机网络基础": "net-bank.js"
  };
  var _loadedSubjectBanks = {};   // 已加载完成的科目
  var _loadingSubjectBanks = {};  // 下载中的科目 -> promise（in-flight 去重，避免同一科并发重复下载）
  function _loadSubjectBankCore(subject, _retryNo) {
    if (_loadedSubjectBanks[subject]) return Promise.resolve();
    if (!_retryNo && _loadingSubjectBanks[subject]) return _loadingSubjectBanks[subject];
    var p = new Promise(function (resolve, reject) {
      var src = SUBJECT_BANK_MAP[subject];
      if (!src) { resolve(); return; }
      var before = (window.STUDY_DATA && window.STUDY_DATA.questions) ? window.STUDY_DATA.questions.length : 0;
      var s = document.createElement("script");
      // 重试时加时间戳，绕过 Service Worker/HTTP 缓存
      s.src = src + "?v=" + V + (_retryNo ? "&t=" + Date.now() : "");
      s.onload = function () {
        // 校验：题库文件必须真实注入了该科目题目（语法错误/被 SW 兜底成 HTML 时长度不会增加）
        var qs = (window.STUDY_DATA && window.STUDY_DATA.questions) ? window.STUDY_DATA.questions : [];
        if (qs.length > before) {
          _loadedSubjectBanks[subject] = true;
          delete _loadingSubjectBanks[subject];
          resolve();
        } else if (!_retryNo) {
          s.parentNode && s.parentNode.removeChild(s);
          delete _loadingSubjectBanks[subject];
          _loadSubjectBankCore(subject, 1).then(resolve, reject);
        } else {
          delete _loadingSubjectBanks[subject];
          reject(new Error("题库内容校验失败: " + subject));
        }
      };
      s.onerror = function () {
        if (!_retryNo) {
          s.parentNode && s.parentNode.removeChild(s);
          delete _loadingSubjectBanks[subject];
          _loadSubjectBankCore(subject, 1).then(resolve, reject);
        } else {
          delete _loadingSubjectBanks[subject];
          reject(new Error("加载失败: " + subject));
        }
      };
      document.head.appendChild(s);
    });
    if (!_retryNo) _loadingSubjectBanks[subject] = p;
    return p;
  }

  /* 后台串行、空闲预加载：一次只下一个科目，弱网下不与前台抢占带宽；
     用户进入某科时 loadSubjectBank 会把该科移出队列、立即插队，并暂停后台剩余下载。 */
  var _foregroundLoading = 0;
  var _prefetchQueue = [];
  function _idle(cb) {
    if (window.requestIdleCallback) window.requestIdleCallback(cb, { timeout: 1000 });
    else setTimeout(cb, 200);
  }
  function _prefetchNext() {
    if (!_prefetchQueue.length) { return; }
    if (_foregroundLoading > 0) { _idle(_prefetchNext); return; } // 前台下载中，后台让出带宽
    var subj = _prefetchQueue.shift();
    if (_loadedSubjectBanks[subj] || _loadingSubjectBanks[subj]) { _idle(_prefetchNext); return; }
    _loadSubjectBankCore(subj).then(function () {
      try { window.dispatchEvent(new CustomEvent("gxzsb:data-ready")); } catch (e) {}
    }).catch(function () {}).then(function () { _idle(_prefetchNext); });
  }
  function _startSubjectPrefetch() {
    if (!_prefetchQueue.length) _prefetchQueue = Object.keys(SUBJECT_BANK_MAP);
    _idle(_prefetchNext);
  }

  /* 前台主动加载（用户点科目）：插队 + 独占带宽；先确保 all-bank(base) 就绪，再加载该科，绝不重复下载 */
  window.loadSubjectBank = function (subject, _retryNo) {
    if (_retryNo) return _loadSubjectBankCore(subject, 1);
    if (_loadedSubjectBanks[subject]) return Promise.resolve();
    var qi = _prefetchQueue.indexOf(subject);
    if (qi >= 0) _prefetchQueue.splice(qi, 1);
    _foregroundLoading++;
    var done = function () { _foregroundLoading = Math.max(0, _foregroundLoading - 1); };
    var base = window.gxzsbEnsureBase ? window.gxzsbEnsureBase() : Promise.resolve();
    return base.then(function () {
      return _loadSubjectBankCore(subject);
    }).then(function (v) { done(); return v; }, function (e) { done(); throw e; });
  };
  window.isSubjectBankLoaded = function (subject) {
    return !!_loadedSubjectBanks[subject];
  };

  /* 英语拓展学习（english-extra.js）按需加载：短文/阅读/短语/写作/语法 */
  var _extraLoaded = false;
  window.loadEnglishExtra = function () {
    return new Promise(function (resolve, reject) {
      if (_extraLoaded) { resolve(); return; }
      var s = document.createElement("script");
      s.src = "english-extra.js?v=" + V;
      s.onload = function () {
        if (window.EN_EXTRA) { _extraLoaded = true; resolve(); }
        else { reject(new Error("拓展数据校验失败")); }
      };
      s.onerror = function () { reject(new Error("拓展数据加载失败")); };
      document.head.appendChild(s);
    });
  };
  window.isEnglishExtraLoaded = function () { return _extraLoaded; };

  function $(id) { return document.getElementById(id); }

  /* ---------- 加载页进度 ---------- */
  function setProgress(done, total) {
    var pct = total ? Math.round(done / total * 100) : 0;
    var bar = $("bootBar");
    if (bar) bar.style.width = pct + "%";
    var count = $("bootCount");
    if (count) count.textContent = Math.min(done, total) + " / " + total;
    var sub = $("bootSub");
    if (sub) sub.textContent = "正在加载题库数据…";
  }

  /* ---------- 浮层提示 ---------- */
  var toastTimer = null;
  function toastEl() {
    var t = $("bootToast");
    if (!t) {
      t = document.createElement("div");
      t.id = "bootToast";
      document.body.appendChild(t);
    }
    return t;
  }
  /* 轻提示：短暂显示后自动消失 */
  function toast(msg, ms) {
    var t = toastEl();
    if (toastTimer) clearTimeout(toastTimer);
    t.className = "boot-toast";
    t.textContent = msg;
    t.classList.remove("is-hide");
    toastTimer = setTimeout(function () { t.classList.add("is-hide"); }, ms || 1600);
  }
  /* 失败提示：常驻，带重新加载入口 */
  function toastFail(failedLabels) {
    var t = toastEl();
    if (toastTimer) clearTimeout(toastTimer);
    t.className = "boot-toast is-error";
    t.innerHTML = "部分数据加载失败：" + failedLabels.join("、") +
      ' <button id="bootRetry" type="button" class="boot-retry">重新加载</button>';
    var btn = $("bootRetry");
    if (btn) btn.addEventListener("click", function () { location.reload(); });
  }
  /* 加载成功：立即隐藏所有浮层提示，避免残留 */
  function toastDone() {
    if (toastTimer) clearTimeout(toastTimer);
    var t = $("bootToast");
    if (t) t.classList.add("is-hide");
  }

  /* 首帧：统一品牌加载态；app.js 注入后按登录态渲染登录页（未登录且未免登）或首页（游客/已登录）。
     登录表单与「先逛逛」免登入口统一由 app.js 的 viewLogin 管理，避免两套登录 UI 与事件处理冲突。 */
  function shell() {
    document.body.classList.add("boot-loading");
    var app = $("app");
    if (app) {
      app.innerHTML = '<div class="boot" style="padding-top:40vh;text-align:center;opacity:.5">⟳</div>';
    }
  }

  /* 加载单个脚本：下载成功后校验其定义的全局键，防「假成功」（如 SW 兜底返回 HTML） */
  function loadScript(src, timeout, verify) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        s.onload = s.onerror = null;
        try { document.head.removeChild(s); } catch (e) {}
        reject(new Error("timeout:" + src));
      }, timeout);
      s.onload = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (verify && !(typeof window !== "undefined" && window[verify])) {
          try { document.head.removeChild(s); } catch (e) {}
          reject(new Error("verify:" + src + " (missing " + verify + ")"));
          return;
        }
        resolve();
      };
      s.onerror = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { document.head.removeChild(s); } catch (e) {}
        reject(new Error("error:" + src));
      };
      document.head.appendChild(s);
    });
  }

  /* 单脚本加载：带超时与重试，返回失败标签（null 表示成功） */
  async function loadWithRetry(script, index, total) {
    for (var attempt = 0; attempt <= MAX_RETRY; attempt++) {
      try {
        await loadScript(script.src + "?v=" + V, TIMEOUT, script.verify);
        return null;
      } catch (e) {
        if (attempt < MAX_RETRY) {
          toast(script.label + "加载失败，正在重试…", 2600);
          await new Promise(function (r) { setTimeout(r, 500); });
        } else {
          return script.label;
        }
      }
    }
    return script.label;
  }

  function injectAppJs() {
    var appJs = document.createElement("script");
    appJs.src = "app.js?v=" + V;
    appJs.onerror = function () { toastFail(["主程序 app.js"]); };
    document.head.appendChild(appJs);
  }

  async function boot() {
    shell();

    /* PHASE1：先加载必需配置（sb-config），立即注入 app.js 让页面可交互；
       supabase SDK（213KB）后台异步加载，不阻塞刷题。
       用户点登录时若 SDK 未就绪，提示"正在加载"；加载失败则降级为纯本地模式。 */
    var cfgScript = { src: "sb-config.js", required: true, label: "配置", verify: "SB_CONFIG" };
    var cfgFail = await loadWithRetry(cfgScript, 0, 1);
    if (cfgFail) { toastFail([cfgFail]); return; }

    // 立即注入 app.js，页面开始渲染
    toastDone();
    document.body.classList.remove("boot-loading");
    injectAppJs();

    // supabase SDK 后台异步加载，不阻塞主流程
    var sbScript = { src: "vendor/supabase.min.js", required: false, label: "登录组件", verify: "" };
    function loadSb() {
      loadWithRetry(sbScript, 0, 1).then(function (failLabel) {
        if (failLabel) {
          // SDK 加载失败：静默降级为本地模式，不打扰用户
          try { window.dispatchEvent(new CustomEvent("gxzsb:sb-unavailable")); } catch (e) {}
        } else {
          try { window.dispatchEvent(new CustomEvent("gxzsb:sb-ready")); } catch (e) {}
        }
      });
    }
    /* 落在背单词页时，213KB 的登录 SDK 会明显挤掉 app.js / 词库的带宽：
       先让页面和词库优先，SDK 稍后再补（点登录时如果还没到会提示初始化中）。 */
    if (/^#\/(words|word-|extra)/.test(location.hash || "")) setTimeout(loadSb, 4000);
    else loadSb();
  }

  /* PHASE2（数据）延迟到进入主界面后再启动：未登录不下载数据，弱网下登录认证请求优先、
     不被题库文件抢占带宽。app.js 渲染主界面时调用 gxzsbEnsureData；点科目时 loadSubjectBank 也会确保。 */
  var _dataPromise = null;
  var _basePromise = null;
  /* 基础题库（all-bank）单独可启动：点科目时需要它，不能等词库排队 */
  function startBase() {
    if (_basePromise) return _basePromise;
    var allScript = DATA_SCRIPTS.filter(function (s) { return s.src === "all-bank.js"; })[0];
    _basePromise = (async function () {
      var af = await loadWithRetry(allScript, 0, 1);
      if (af) throw new Error(af);
    })();
    return _basePromise;
  }
  function startData() {
    if (_dataPromise) return _dataPromise;
    /* 第一步：all-bank 最先（做题基础：初始化 STUDY_DATA、meta/chapters），小而关键。
       做成可延后的启动：落在背单词页时可以把它排到词库后面，别和词库抢带宽。 */
    _dataPromise = (async function () {
      /* 直接落在背单词/词库相关页面时，先把词库拿到手再加载其余数据：
         弱网下 9 个脚本并发会把 150KB 的词库挤到队尾，页面就得干等十几秒。 */
      var focusWords = /^#\/(words|word-|extra)/.test(location.hash || "");
      if (focusWords) {
        try {
          await window.gxzsbEnsureWords();
          try { window.dispatchEvent(new CustomEvent("gxzsb:words-ready")); } catch (e) {}
          setProgress(1, 9);
        } catch (e) {}
        startBase();
      } else {
        /* 其他页面：词库和基础题库同时起跑，背单词是从首页第一屏就能点进来的功能 */
        try { window.gxzsbEnsureWords().catch(function () {}); } catch (e) {}
        startBase();
      }
      try {
        await _basePromise;
        window.GXZSB_BASE_READY = true;
        try { window.dispatchEvent(new CustomEvent("gxzsb:base-ready")); } catch (e) {}
        /* base 就绪即可做题：串行空闲预加载五科（前台点科目插队、后台让位） */
        setTimeout(_startSubjectPrefetch, 300);
        /* 功能脚本（单词/公式/学习手册等）并行加载，不阻塞做题；失败仅提示不阻断 */
        var small = DATA_SCRIPTS.filter(function (s) { return s.src !== "all-bank.js"; });
        var failed = [];
        var doneCount = 0;
        var total = small.length;
        await Promise.all(small.map(function (script) {
          /* 已提前起跑过的脚本（如单词书）直接跳过，不重复下载；
             注意只能按文件名判断：多个脚本的 verify 都是 STUDY_DATA，按 verify 判断会误跳过 */
          if (script.src === "wordbook.js" && window.WORDS) { doneCount++; setProgress(doneCount, total); return Promise.resolve(); }
          return loadWithRetry(script, 0, total).then(function (f) {
            doneCount++;
            setProgress(doneCount, total);
            if (f && script.required) failed.push(f);
          });
        }));
        window.GXZSB_DATA_READY = true;
        toastDone();
        try { window.dispatchEvent(new CustomEvent("gxzsb:data-ready")); } catch (e) {}
        if (failed.length) toastFail(failed);
      } catch (e) {
        _dataPromise = null;   // all-bank 失败：允许下次（点科目/重渲染）重试
        _basePromise = null;
        toastFail([String((e && e.message) || e)]);
        throw e;
      }
    })();
    return _dataPromise;
  }
  window.gxzsbEnsureData = function () { return startData(); };
  /* 只要基础题库：直接起 all-bank，不因为「当前在背单词页」被词库挡住 */
  window.gxzsbEnsureBase = function () {
    startData();
    return startBase();
  };

  /* 单词书单独暴露一个「去重 + 校验 + 重试」的加载入口：
     app.js 的背单词页直接复用它，避免和后台预加载各下一份 748KB 的词库。
     页面等不到数据时也能拿到明确的失败原因，而不是一直转圈。 */
  var _wordPromise = null;
  window.gxzsbEnsureWords = function () {
    if (window.WORDS && window.WORDS.getStats) return Promise.resolve();
    if (_wordPromise) return _wordPromise;
    _wordPromise = loadWithRetry({ src: "wordbook.js", label: "单词书", verify: "WORDS" }, 0, 1)
      .then(function (failLabel) {
        if (failLabel) { _wordPromise = null; throw new Error(failLabel); }
      }, function (e) {
        _wordPromise = null;
        throw e;
      });
    return _wordPromise;
  };

  /* 断网/联网提示 */
  function netBar() {
    var b = document.getElementById("netBar");
    if (!b) {
      b = document.createElement("div");
      b.id = "netBar";
      b.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:9998;padding:6px 16px;text-align:center;font-size:12px;background:#ef4444;color:#fff;transform:translateY(-100%);transition:transform .2s;";
      document.body.appendChild(b);
    }
    return b;
  }
  function updateNet() {
    var b = netBar();
    var online = navigator.onLine;
    b.textContent = online ? "已恢复联网" : "当前离线，刷题不受影响，同步将暂停";
    b.style.background = online ? "#22c55e" : "#ef4444";
    b.style.transform = online ? "translateY(-100%)" : "translateY(0)";
    if (online) setTimeout(function(){ b.style.transform = "translateY(-100%)"; }, 2000);
  }
  window.addEventListener("online", updateNet);
  window.addEventListener("offline", updateNet);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
