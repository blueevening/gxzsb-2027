#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.3.7 #28 线上复验：词汇模考策略（vocabTagOf / section 正确率驱动 examExclude）。
#
# 与本地 8194 冒烟不同，本脚本默认直接打 GitHub Pages 线上站点，用于发版后长超时复验：
#   桌面 1280：
#     1) 冷启动（无 history）english-full 考前页状态条=样本不足基线；开考 vocab section 20 题零 examExclude；
#     2) 注入 20 题全对的 vocab section history 后，考前条显示「已按数据放宽」；开考 vocab section 抽到原 examExclude 词汇题；
#   移动 390：考前页无横向溢出、策略条可见、深色背景 #1e1e1e；
#   全程无 pageerror。
# 线上大 JS（english-bank.js ~1.9MB）在弱网下加载慢，整体 180s 等待 + 3 次重试。
#
# 用法：
#   python3 tests/e2e/online-vocab-exam-policy-smoke.py
#   GXZSB_BASE=http://127.0.0.1:8194/index.html python3 tests/e2e/online-vocab-exam-policy-smoke.py   # 改打本地
#   GXZSB_CHROMIUM=/path/to/chromium python3 tests/e2e/online-vocab-exam-policy-smoke.py
import asyncio, os, sys, time
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "https://blueevening.github.io/gxzsb-2027/index.html")
CHROMIUM = os.environ.get("GXZSB_CHROMIUM", "/usr/local/bin/chromium")
TIMEOUT = 180000
RETRIES = 3
fails = []

def check(c, m):
    print(("  PASS " if c else "  FAIL ") + m)
    if not c:
        fails.append(m)

async def wait_ready(pg):
    await pg.goto(BASE + ("&" if "?" in BASE else "?") + "cb=" + str(int(time.time() * 1000)) + "#/mock",
                  wait_until="domcontentloaded", timeout=TIMEOUT)
    await pg.wait_for_function(
        "()=>window.__debug&&window.__debug.getQ&&window.__debug.getQ().length>=2400", timeout=TIMEOUT)
    await pg.wait_for_selector(".exam-card-v2", timeout=30000)

async def fresh_start(pg, inject=False):
    await pg.evaluate("""()=>{
      window.__debug.state.history=[]; window.__debug.state.session=null;
      try{localStorage.removeItem('gxzsb.his3');localStorage.removeItem('gxzsb.vocabExamPolicy.v1');localStorage.removeItem('gxzsb.session');}catch(e){}
      window.__debug.state.vocabExamPolicy=window.__debug.loadVocabExamPolicy();
    }""")
    if inject:
        await pg.evaluate("""()=>{
          const D=window.__debug,Q=D.getQ();
          const ids=Q.filter(q=>q.subject==='英语'&&q.type==='single').slice(0,20).map(q=>q.id);
          const sec=Object.fromEntries(ids.map(id=>[id,{sectionKey:'vocab'}]));
          const res=Object.fromEntries(ids.map(id=>[id,true]));
          const sc=Object.fromEntries(ids.map(id=>[id,1]));
          D.state.history=[{id:'ex-inj',title:'t',at:Date.now(),ok:20,total:20,answered:20,acc:100,score:40,fullScore:40,
            ids,results:res,scores:sc,answers:{},
            exam:{planId:'english-full',scoreOf:Object.fromEntries(ids.map(id=>[id,2])),sectionOf:sec}}];
          window.__debug.render();
        }""")
        await pg.wait_for_timeout(200)
    await pg.evaluate("""()=>{const b=document.querySelector('[data-act=exam-start][data-plan=english-full]');if(b)b.click();}""")
    await pg.wait_for_selector(".exam-start-card", timeout=30000)
    await pg.wait_for_timeout(200)

async def click_exam(pg):
    await pg.evaluate("""()=>{const b=document.querySelector('[data-act=exam][data-plan=english-full]');if(b)b.click();}""")
    await pg.wait_for_selector(".practice-wrap", timeout=60000)
    await pg.wait_for_function(
        "()=>window.__debug.state.session&&window.__debug.state.session.exam&&window.__debug.state.session.q&&window.__debug.state.session.q.length>0",
        timeout=30000)
    await pg.wait_for_timeout(300)

async def vocab_ids(pg):
    return await pg.evaluate("""()=>{const s=window.__debug.state.session,sec=s.exam.sectionOf;
      return s.q.filter(q=>sec[q.id]&&sec[q.id].sectionKey==='vocab').map(q=>({id:q.id,ch:q.chapter,ex:!!q.examExclude}));}""")

async def run_desktop(b):
    print("\n[桌面 1280]")
    ctx = await b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
    pg = await ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await wait_ready(pg)
    # 冷启动基线
    await fresh_start(pg, False)
    bar = await pg.evaluate("()=>{const e=document.querySelector('[data-vocab-policy]');return e?e.innerText.trim():null;}")
    check(bar and "词汇模考策略" in bar and "样本不足" in bar, f"冷启动考前条为样本不足基线（{bar}）")
    await click_exam(pg)
    cold = await vocab_ids(pg)
    check(len(cold) == 20 and all(not x["ex"] for x in cold), f"冷启动 vocab 20 题且零 exclude（n={len(cold)}）")
    await pg.close()
    # 高正确率 relax
    pg2 = await ctx.new_page()
    pg2.on("pageerror", lambda e: errs.append(str(e)))
    await wait_ready(pg2)
    await fresh_start(pg2, True)
    bar2 = await pg2.evaluate("()=>{const e=document.querySelector('[data-vocab-policy]');return e?e.innerText.trim():null;}")
    check(bar2 and "放宽" in bar2, f"高正确率考前条显示放宽（{bar2}）")
    await click_exam(pg2)
    hot = await vocab_ids(pg2)
    hot_ex = [x for x in hot if x["ex"]]
    check(len(hot) == 20 and len(hot_ex) >= 1, f"relax 后 vocab 20 题且抽到 exclude 词汇题（n={len(hot)},ex={len(hot_ex)}）")
    await pg2.close()
    check(not errs, f"桌面无 pageerror（{errs[:2]}）")
    await ctx.close()

async def run_mobile(b):
    print("\n[移动 390]")
    ctx = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = await ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await wait_ready(pg)
    await fresh_start(pg, False)
    overflow = await pg.evaluate("()=>document.documentElement.scrollWidth-window.innerWidth")
    check(overflow <= 1, f"移动考前页无横向溢出（{overflow}px）")
    bar = await pg.evaluate("()=>{const e=document.querySelector('[data-vocab-policy]');const r=e.getBoundingClientRect();return {t:e.innerText.trim(),v:r.width>0};}")
    check(bar["v"] and "词汇模考策略" in bar["t"], f"移动策略条可见（{bar['t'][:30]}）")
    await pg.evaluate("()=>document.documentElement.setAttribute('data-theme','dark')")
    await pg.wait_for_timeout(300)
    bg = await pg.evaluate("()=>{const e=document.querySelector('[data-vocab-policy]');return getComputedStyle(e).backgroundColor;}")
    check(bg == "rgb(30, 30, 30)", f"移动深色策略条背景 #1e1e1e（{bg}）")
    check(not errs, f"移动无 pageerror（{errs[:2]}）")
    await ctx.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROMIUM,
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        last = None
        for attempt in range(RETRIES):
            try:
                await run_desktop(b)
                await run_mobile(b)
                break
            except Exception as e:
                last = e
                print(f"  [重试 {attempt + 1}/{RETRIES}] {type(e).__name__}: {str(e)[:200]}")
                await asyncio.sleep(3)
        else:
            raise last
        await b.close()
    print("\n==== online-vocab-exam-policy-smoke RESULT ====")
    if fails:
        print("FAIL:", fails)
        sys.exit(1)
    print("ONLINE VOCAB EXAM POLICY VERIFY PASSED")

asyncio.run(main())
