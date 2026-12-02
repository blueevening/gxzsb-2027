#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.2.5 P0 回归：模考会话必须与题库页遗留的题型筛选(state.filters.type)隔离。
# 线上事故：用户在题库筛过「阅读」后，数学/专业卷开考被 startSession 二次过滤成 0 题、
# 英语卷仅剩 5 篇阅读题组、文化合卷仅英语阅读。本脚本注入持久化筛选后逐卷真实点击开考，
# 断言考试题量完整、做题页有题目 DOM；并反向验证非考试练习会话仍受筛选（修复不过度豁免）。
import asyncio, os, sys, json
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
# planId -> 考试会话题对象数（题组口径：英语 reading 一篇算 1，与 examPlanQuestionCount 一致）
# math 23；english 20+5+5+8+1+1=40；public 文化合卷 23+40=63；
# major 专业合卷三科各27=81；ee/c/net 单科专项各27；full 全真 23+40+81=144
EXPECT = {
    "math-full": 23, "english-full": 40, "public-combined": 63, "major-combined": 81,
    "ee-special": 27, "c-special": 27, "net-special": 27, "full-combined": 144,
}

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def click_visible(pg, sel):
    await pg.evaluate(f"""() => {{
      const els=[...document.querySelectorAll({json.dumps(sel)})];
      const v=els.find(e=>e.offsetParent!==null)||els[0];
      if(v) v.click();
    }}""")

async def run(browser, vp, mobile, label, fails, errs):
    for plan, expect_n in EXPECT.items():
        ctx = await browser.new_context(
            viewport=vp, is_mobile=mobile, has_touch=mobile,
            device_scale_factor=2 if mobile else 1)
        pg = await ctx.new_page()
        pg.on("pageerror", lambda e: errs.append(f"[{label}/{plan}] {e}"))
        try:
            # 持久化题库题型筛选：仅「阅读」（数学/专业题型不匹配，英语仅 reading 匹配）
            await pg.add_init_script(
                "localStorage.setItem('gxzsb.filters', JSON.stringify({diff:[],type:['阅读'],status:[],kind:[]}));")
            await pg.goto(BASE, wait_until="domcontentloaded", timeout=45000)
            await pg.wait_for_function(
                "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
                timeout=60000)
            await pg.wait_for_timeout(500)

            # 确认筛选已被 state 读取
            ftype = await pg.evaluate("() => (window.__debug.state.filters||{}).type || []")
            log(ftype == ["阅读"], f"[{label}/{plan}] 持久化题型筛选已载入（{ftype}）")
            if ftype != ["阅读"]:
                fails.append(f"{label}/{plan} 筛选未载入 {ftype}")

            await pg.evaluate("()=>{location.hash='#/mock';}")
            await pg.wait_for_selector(".exam-card-v2", timeout=15000)
            await pg.wait_for_timeout(250)
            await click_visible(pg, f'[data-act="exam-start"][data-plan="{plan}"]')
            await pg.wait_for_selector(".exam-start-card", timeout=15000)
            await pg.wait_for_timeout(250)
            await click_visible(pg, f'[data-act="exam"][data-plan="{plan}"]')

            await pg.wait_for_selector(".practice-wrap", timeout=30000)
            await pg.wait_for_function(
                f"() => window.__debug.state.session && window.__debug.state.session.exam && window.__debug.state.session.exam.planId==={json.dumps(plan)} && window.__debug.state.session.q.length>0",
                timeout=20000)
            await pg.wait_for_timeout(700)
            snap = await pg.evaluate("""() => {
              const s=window.__debug.state.session;
              return {
                n:s.q.length,
                domStem:document.querySelectorAll('.q-stem').length,
                domOpt:document.querySelectorAll('.opt').length,
                domFill:document.querySelectorAll('.fill-input').length,
                domReading:document.querySelectorAll('.reading-split').length,
                empty:document.body.innerText.includes('没有可练习的题目'),
                route:window.__debug.state.route
              };
            }""")
            hasDom = (snap["domStem"] + snap["domOpt"] + snap["domFill"] + snap["domReading"]) > 0
            log(snap["n"] == expect_n,
                f"[{label}/{plan}] 筛选残留下列考试仍完整组卷 {expect_n} 题（实际 {snap['n']}）")
            if snap["n"] != expect_n:
                fails.append(f"{label}/{plan} 题量 {snap['n']}!={expect_n}")
            log(hasDom and not snap["empty"],
                f"[{label}/{plan}] 做题页渲染题目 DOM（stem={snap['domStem']} opt={snap['domOpt']} fill={snap['domFill']} read={snap['domReading']} empty={snap['empty']}）")
            if not (hasDom and not snap["empty"]):
                fails.append(f"{label}/{plan} 做题页无题目 DOM")
            await pg.screenshot(path=os.path.join(SHOT, f"filter-iso-{label}-{plan}.png"))

            # 反向验证：非考试练习会话仍受筛选约束（豁免仅限 opts.exam）
            if plan == "math-full":
                probe = await pg.evaluate("""() => {
                  const ids = window.STUDY_DATA.questions.filter(q=>q.subject==='高等数学').slice(0,5).map(q=>q.id);
                  window.__debug.state.filters.type = ['阅读'];
                  window.__debug.startSession({ids, title:'probe-filtered'});
                  const nFiltered = window.__debug.state.session.q.length;
                  window.__debug.state.filters.type = [];
                  window.__debug.startSession({ids, title:'probe-clean'});
                  const nClean = window.__debug.state.session.q.length;
                  return {nFiltered, nClean};
                }""")
                log(probe["nFiltered"] == 0 and probe["nClean"] == 5,
                    f"[{label}] 练习会话仍受筛选（筛选下 {probe['nFiltered']} 题，清空后 {probe['nClean']} 题），豁免仅限考试")
                if not (probe["nFiltered"] == 0 and probe["nClean"] == 5):
                    fails.append(f"{label} 练习筛选反向验证异常 {probe}")
        except Exception as e:
            fails.append(f"{label}/{plan} EXC {e!r}")
            print(f"  FAIL [{label}/{plan}] EXC {e!r}")
            try:
                await pg.screenshot(path=os.path.join(SHOT, f"filter-iso-{label}-{plan}-err.png"))
            except Exception:
                pass
        finally:
            await ctx.close()

async def main():
    os.makedirs(SHOT, exist_ok=True)
    fails, errs = [], []
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run(browser, {"width":1280,"height":900}, False, "desktop", fails, errs)
        await run(browser, {"width":390,"height":844}, True, "mobile", fails, errs)
        await browser.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs:
        fails.append("JS")
    print("\n" + ("EXAM-FILTER-ISOLATION SMOKE PASSED" if not fails else "EXAM-FILTER-ISOLATION SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
