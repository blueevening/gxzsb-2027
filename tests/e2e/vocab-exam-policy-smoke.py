#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.3.7 #28 词汇标签化 + 模考 section 正确率驱动 examExclude 保守策略冒烟：
#  纯函数层（window.__debug）：
#   1) vocabTagOf 对 ch-en-vocab 词汇题 / 语法知识点 / 阅读题分类；
#   2) computeVocabSectionStats 仅聚合 english-full 的 vocab section（scores ratio / results 布尔）；
#   3) decideVocabExamPolicy 决策矩阵：disabled / no-data / 样本不足 / 高正确率 relax / 低正确率维持 / 灰区维持；
#   4) vocabRelaxIdSet 仅在 relax + 白名单卷时放宽带 examExclude 的纯词汇标签题；
#  浏览器组卷层：
#   5) 冷启动（无 history）开 english-full：vocab section 不含 examExclude 题（维持 PR#20 基线）；
#   6) 注入高正确率 vocab history 后重开：vocab section 能抽到 ch-en-vocab 词汇题（relax 生效）；
#   7) 考前确认页出现只读策略状态条；移动390无横向溢出；深色可见；全程无 pageerror。
# 说明：组卷走真实 UI（data-nav=mock -> exam-start -> 考前页 data-act=exam），复用 _exam_nav.start_exam。
import asyncio, os, sys, time
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _exam_nav import start_exam  # noqa: E402

fails = []

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

def check(cond, m):
    log(cond, m)
    if not cond:
        fails.append(m)

async def open_app(pg, hash_route=""):
    url = BASE.split("#")[0] + "?cb=" + str(int(time.time() * 1000)) + ("#/" + hash_route if hash_route else "")
    await pg.goto(url, wait_until="domcontentloaded", timeout=60000)
    # 题库按需异步加载：等 STUDY_DATA 全量；app 闭包内 Q 由 data-ready 重建（__debug.Q 是初始引用，故用 getQ()）
    await pg.wait_for_function(
        "()=>window.STUDY_DATA&&window.STUDY_DATA.questions&&window.STUDY_DATA.questions.length>=2400",
        timeout=60000)
    await pg.wait_for_function(
        "()=>window.__debug&&window.__debug.getQ&&window.__debug.getQ().length>=2400", timeout=30000)
    await pg.wait_for_timeout(300)

def Date_now():
    return int(time.time() * 1000)

# 构造一条 english-full vocab section 历史：vocabIds 为该场 vocab 题，correct 控制正确率
def make_history(vocab_ids, correct_ratio, plan_id="english-full"):
    n = len(vocab_ids)
    k = round(n * correct_ratio)
    ids = list(vocab_ids)
    sectionOf = {}
    results = {}
    scores = {}
    for i, vid in enumerate(ids):
        sectionOf[vid] = {"id": vid, "score": 2, "sectionKey": "vocab", "sectionLabel": "词汇与语法"}
        ok = i < k
        results[vid] = ok
        scores[vid] = 1 if ok else 0
    return [{
        "id": "ex-test-" + str(int(time.time() * 1000)) + "-" + str(n) + "-" + str(correct_ratio),
        "title": "英语考纲卷", "at": Date_now(), "ok": k, "total": n, "answered": n,
        "acc": round(k / n * 100), "score": k * 2, "fullScore": n * 2,
        "ids": ids, "results": results, "scores": scores, "answers": {},
        "exam": {"planId": plan_id, "scoreOf": {vid: 2 for vid in ids}, "sectionOf": sectionOf}
    }]

async def pure_function_tests(pg):
    print("\n[1] 纯函数层：标签 / 统计 / 决策 / 放宽集合")
    r = await pg.evaluate("""()=>{
      const D=window.__debug; const Q=D.getQ(); const out={};
      // 1) 标签
      const vocabQ=Q.find(q=>q.chapter==='ch-en-vocab'&&q.type==='single');
      const gramQ=Q.find(q=>q.subject==='英语'&&q.type==='single'&&/时态|从句|非谓语/.test(q.knowledgePoint||''));
      const readQ=Q.find(q=>q.subject==='英语'&&q.type==='reading');
      out.tagVocab = vocabQ ? D.vocabTagOf(vocabQ) : null;
      out.tagGrammar = gramQ ? D.vocabTagOf(gramQ) : null;
      out.tagRead = readQ ? D.vocabTagOf(readQ) : null;
      out.vocabExcludedCount = Q.filter(q=>q.examExclude && D.vocabTagOf(q)==='vocab').length;
      // 2) 统计：构造 20 题 vocab，正确率 0.9；另塞一条 read section 不应计入
      const vocabIds=Q.filter(q=>q.subject==='英语'&&q.type==='single').slice(0,20).map(q=>q.id);
      const h=[{id:'h1',exam:{planId:'english-full',sectionOf:Object.fromEntries(vocabIds.map(id=>[id,{sectionKey:'vocab'}]))},
                ids:vocabIds,results:Object.fromEntries(vocabIds.map((id,i)=>[id,i<18])),scores:null}];
      out.statsHigh = D.computeVocabSectionStats(h,'english-full');
      const hOther=[{id:'h2',exam:{planId:'math-full',sectionOf:{}},ids:[],results:{},scores:null}];
      out.statsOtherPlan = D.computeVocabSectionStats(h.concat(hOther),'english-full');
      // 3) 决策矩阵（用独立 policy，避免污染 state）
      const pol=D.loadVocabExamPolicy();
      const mk=(total,acc,extra={})=>D.decideVocabExamPolicy(
        {total,correct:Math.round(total*acc),acc,exams:1}, Object.assign({},pol,extra));
      out.decDisabled = D.decideVocabExamPolicy({total:20,acc:0.95},Object.assign({},pol,{enabled:false}));
      out.decNoData = D.decideVocabExamPolicy({total:0,acc:null},pol);
      out.decInsufficient = mk(5,0.95);
      out.decHigh = mk(20,0.90);
      out.decLow = mk(20,0.40);
      out.decGray = mk(20,0.70);
      // 4) relax 集合
      const highDec=D.decideVocabExamPolicy({total:20,acc:0.9},pol);
      out.relaxHighSize = D.vocabRelaxIdSet('english-full',highDec).size;
      out.relaxOtherPlan = D.vocabRelaxIdSet('math-full',highDec).size;
      const lowDec=D.decideVocabExamPolicy({total:20,acc:0.4},pol);
      out.relaxLowSize = D.vocabRelaxIdSet('english-full',lowDec).size;
      return out;
    }""")
    check(r["tagVocab"] == "vocab", f"ch-en-vocab 词汇题标签=vocab（实际 {r['tagVocab']}）")
    check(r["tagGrammar"] in ("vocab-grammar", "vocab"), f"语法知识点标签为 vocab-grammar/vocab（实际 {r['tagGrammar']}）")
    check(r["tagRead"] is None, f"阅读题不打词汇标签（实际 {r['tagRead']}）")
    check(r["vocabExcludedCount"] >= 100, f"被软降级的纯词汇标签题≥100（实际 {r['vocabExcludedCount']}）")
    check(r["statsHigh"]["total"] == 20 and abs(r["statsHigh"]["acc"] - 0.9) < 1e-9,
          f"section 统计聚合 20 题/正确率0.9（实际 {r['statsHigh']['total']}/{r['statsHigh']['acc']}）")
    check(r["statsOtherPlan"]["total"] == 20, "非 english-full 卷历史不计入 vocab 统计")
    check(r["decDisabled"]["action"] == "baseline" and r["decDisabled"]["reason"] == "disabled", "enabled=false 关闭策略维持基线")
    check(r["decNoData"]["reason"] == "no-data", "无历史 -> no-data 基线")
    check(r["decInsufficient"]["reason"] == "insufficient-sample", "样本<10 -> insufficient-sample 基线")
    check(r["decHigh"]["action"] == "relax" and r["decHigh"]["reason"] == "high-acc", "正确率≥0.8 -> relax")
    check(r["decLow"]["action"] == "baseline" and r["decLow"]["reason"] == "low-acc-keep-baseline", "低正确率 -> 维持基线（不自动新增排除）")
    check(r["decGray"]["action"] == "baseline" and r["decGray"]["reason"] == "gray-zone-keep-baseline", "灰区 -> 维持基线")
    check(r["relaxHighSize"] >= 100, f"高正确率 relax 集合含被排除纯词汇题≥100（实际 {r['relaxHighSize']}）")
    check(r["relaxOtherPlan"] == 0, "relax 仅对白名单 english-full 生效，其他卷为空集")
    check(r["relaxLowSize"] == 0, "低正确率不放宽（空集）")

async def exam_vocab_section_ids(pg):
    # 开考后从 session.q + exam.sectionOf 取 vocab section 题 id
    return await pg.evaluate("""()=>{
      const s=window.__debug.state.session; if(!s||!s.exam) return null;
      const sec=s.exam.sectionOf||{};
      return s.q.filter(q=>sec[q.id]&&sec[q.id].sectionKey==='vocab').map(q=>({id:q.id,ch:q.chapter,ex:!!q.examExclude,tag:window.__debug.vocabTagOf(q)}));
    }""")

async def _fresh_mock_page(ctx):
    """全新 page 并进入 english-full 考前确认页（独立内存 session，避免草稿/幂等污染）。
    不在此注入 history：start_exam helper 的 data-nav 点击会 render 重建 state，冲掉内存注入；
    高正确率 history 改在考前页注入后直接点正式开考。"""
    pg = await ctx.new_page()
    await open_app(pg)
    await pg.goto(BASE.split("#")[0] + "?cb=" + str(int(time.time()*1000)) + "#/mock", wait_until="domcontentloaded", timeout=60000)
    await pg.wait_for_selector(".exam-card-v2", timeout=20000)
    # 清历史/策略/考试草稿，保证干净基线（避免上一场开考残留草稿卡污染截图与幂等）
    await pg.evaluate("""()=>{
      window.__debug.state.history=[];
      window.__debug.state.session=null;
      try{localStorage.removeItem('gxzsb.his3');}catch(e){}
      try{localStorage.removeItem('gxzsb.vocabExamPolicy.v1');}catch(e){}
      try{localStorage.removeItem('gxzsb.session');}catch(e){}
      window.__debug.state.vocabExamPolicy=window.__debug.loadVocabExamPolicy();
    }""")
    await pg.evaluate("""()=>{const b=document.querySelector('[data-act=exam-start][data-plan=english-full]');if(b)b.click();}""")
    await pg.wait_for_selector(".exam-start-card", timeout=15000)
    await pg.wait_for_timeout(200)
    return pg

async def _inject_high_acc(pg):
    # 考前页注入高正确率 vocab history（此时不再发生会重建 state 的导航点击）
    await pg.evaluate("""()=>{
      const D=window.__debug; const Q=D.getQ();
      const ids=Q.filter(q=>q.subject==='英语'&&q.type==='single').slice(0,20).map(q=>q.id);
      const sec=Object.fromEntries(ids.map(id=>[id,{sectionKey:'vocab'}]));
      const res=Object.fromEntries(ids.map(id=>[id,true]));
      const sc=Object.fromEntries(ids.map(id=>[id,1]));
      D.state.history=[{id:'ex-inject-'+Date.now(),title:'英语考纲卷',at:Date.now(),ok:20,total:20,answered:20,acc:100,
        score:40,fullScore:40,ids,results:res,scores:sc,answers:{},
        exam:{planId:'english-full',scoreOf:Object.fromEntries(ids.map(id=>[id,2])),sectionOf:sec}}];
      window.__debug.render();  // 注入内存 history 后手动重渲染考前页，刷新策略状态条
    }""")
    await pg.wait_for_timeout(200)

async def _click_start_exam(pg):
    # 考前确认页 -> 正式开考（不经过 start_exam helper 的 data-nav，避免 render 冲掉注入 history）
    await pg.evaluate("""()=>{const b=document.querySelector('[data-act=exam][data-plan=english-full]');if(b)b.click();}""")
    await pg.wait_for_selector(".practice-wrap", timeout=30000)
    await pg.wait_for_function(
        "()=>window.__debug.state.session&&window.__debug.state.session.exam&&window.__debug.state.session.q&&window.__debug.state.session.q.length>0",
        timeout=20000)
    await pg.wait_for_timeout(300)

async def browser_grouping_tests(ctx):
    print("\n[2] 浏览器组卷层：冷启动基线 vs 高正确率 relax（独立 page）")
    # ---- 冷启动 ----
    pg = await _fresh_mock_page(ctx)
    await _click_start_exam(pg)
    cold = await exam_vocab_section_ids(pg)
    check(cold is not None and len(cold) == 20, f"冷启动 english-full vocab section 抽 20 题（实际 {None if cold is None else len(cold)}）")
    cold_ex = [x for x in cold if x["ex"]]
    check(len(cold_ex) == 0, f"冷启动 vocab section 不含 examExclude 题（实际 {len(cold_ex)}）")
    print(f"    冷启动 vocab section 章节分布: {dict((c, sum(1 for x in cold if x['ch']==c)) for c in set(x['ch'] for x in cold))}")
    await pg.close()

    # ---- 高正确率 relax（全新 page：考前页注入后直接开考）----
    pg2 = await _fresh_mock_page(ctx)
    await _inject_high_acc(pg2)
    # 注入后考前条应反映 relax
    bar2 = await pg2.evaluate("()=>{const el=document.querySelector('[data-vocab-policy]');return el?el.innerText.trim():null;}")
    check(bar2 is not None and "放宽" in bar2, f"注入高正确率后考前条显示放宽（{bar2}）")
    await _click_start_exam(pg2)
    hot = await exam_vocab_section_ids(pg2)
    check(hot is not None and len(hot) == 20, f"高正确率后 vocab section 仍抽 20 题（实际 {None if hot is None else len(hot)}）")
    hot_ex = [x for x in hot if x["ex"]]
    hot_vocab = [x for x in hot if x["tag"] == "vocab"]
    print(f"    高正确率 vocab section: examExclude={len(hot_ex)} 纯词汇标签={len(hot_vocab)} 章节={dict((c, sum(1 for x in hot if x['ch']==c)) for c in set(x['ch'] for x in hot))}")
    check(len(hot_ex) >= 1, f"relax 后 vocab section 至少抽到 1 道原 examExclude 词汇题（实际 {len(hot_ex)}）")
    check(len(hot_vocab) >= 1, f"relax 后 vocab section 含纯词汇标签题（实际 {len(hot_vocab)}）")
    await pg2.close()

    # ---- 考前状态条（冷启动文案，独立 page 到考前页）----
    pg3 = await _fresh_mock_page(ctx)
    bar = await pg3.evaluate("""()=>{const el=document.querySelector('[data-vocab-policy]');if(!el)return null;const r=el.getBoundingClientRect();return {text:el.innerText.trim(),visible:r.width>0&&r.height>0};}""")
    check(bar is not None and bar["visible"] and "词汇模考策略" in bar["text"], f"考前页显示只读策略状态条（{bar}）")
    await pg3.screenshot(path=os.path.join(SHOT, "vocab-policy-start-desktop.png"))
    await pg3.close()

async def mobile_and_dark(pg):
    print("\n[3] 移动390 + 深色")
    # 移动：考前页状态条无横向溢出
    await pg.goto(BASE.split("#")[0] + "?cb=" + str(int(time.time()*1000)) + "#/mock", wait_until="domcontentloaded", timeout=60000)
    await pg.wait_for_selector(".exam-card-v2", timeout=20000)
    await pg.evaluate("""()=>{const b=document.querySelector('[data-act=exam-start][data-plan=english-full]');if(b)b.click();}""")
    await pg.wait_for_selector(".exam-start-card", timeout=15000)
    await pg.wait_for_timeout(300)
    overflow = await pg.evaluate("()=>document.documentElement.scrollWidth-window.innerWidth")
    check(overflow <= 1, f"移动考前页无横向溢出（{overflow}px）")
    await pg.screenshot(path=os.path.join(SHOT, "vocab-policy-start-mobile.png"))
    # 深色
    await pg.evaluate("()=>document.documentElement.setAttribute('data-theme','dark')")
    await pg.wait_for_timeout(300)
    dvis = await pg.evaluate("""()=>{const el=document.querySelector('[data-vocab-policy]');if(!el)return null;const cs=getComputedStyle(el);const r=el.getBoundingClientRect();return {visible:r.width>0&&r.height>0,bg:cs.backgroundColor,color:cs.color};}""")
    check(dvis is not None and dvis["visible"], f"深色下策略条可见（{dvis}）")
    await pg.screenshot(path=os.path.join(SHOT, "vocab-policy-start-dark.png"))

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        # 桌面
        ctx = await b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
        pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await open_app(pg)
        await pure_function_tests(pg)
        await browser_grouping_tests(ctx)
        check(not errs, f"桌面全程无 pageerror（{errs[:2]}）")
        await ctx.close()
        # 移动
        ctx = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = await ctx.new_page()
        merrs = []
        pg.on("pageerror", lambda e: merrs.append(str(e)))
        await open_app(pg)
        await mobile_and_dark(pg)
        check(not merrs, f"移动全程无 pageerror（{merrs[:2]}）")
        await ctx.close()
        await b.close()

    print("\n==== vocab-exam-policy-smoke RESULT ====")
    if fails:
        print("FAIL:", fails)
        sys.exit(1)
    print("VOCAB EXAM POLICY SMOKE PASSED")

asyncio.run(main())
