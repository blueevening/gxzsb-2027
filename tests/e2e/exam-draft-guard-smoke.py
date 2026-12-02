#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.2.6 模考草稿完整性：V5.2.4 筛选裁剪 bug 可能残留残缺考试草稿（如英语仅剩 5 篇阅读），
# 考前页不得展示「继续考试」卡把用户引入残缺会话；正常完整的暂停草稿必须保留继续入口。
import asyncio, os, sys, json
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def click_visible(pg, sel):
    await pg.evaluate(f"""() => {{
      const els=[...document.querySelectorAll({json.dumps(sel)})];
      const v=els.find(e=>e.offsetParent!==null)||els[0];
      if(v) v.click();
    }}""")

async def goto_start(pg, plan):
    await pg.evaluate("()=>{location.hash='#/mock';}")
    await pg.wait_for_selector(".exam-card-v2", timeout=15000)
    await pg.wait_for_timeout(250)
    await click_visible(pg, f'[data-act="exam-start"][data-plan="{plan}"]')
    await pg.wait_for_selector(".exam-start-card", timeout=15000)
    await pg.wait_for_timeout(300)

async def run(browser, vp, mobile, label, fails, errs):
    # 场景 A：注入残缺英语草稿（仅 5 个 reading id，未提交），考前页应隐藏继续卡
    ctx = await browser.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile,
                                     device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{label}/A] {e}"))
    try:
        await pg.goto(BASE, wait_until="domcontentloaded", timeout=45000)
        await pg.wait_for_function(
            "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
            timeout=60000)
        await pg.wait_for_timeout(400)
        await pg.evaluate("""() => {
          const ids = window.STUDY_DATA.questions.filter(q=>q.type==='reading').slice(0,5).map(q=>q.id);
          const draft = {
            title:'英语考纲卷', ids, i:0, sel:null, submitted:false, results:{}, scores:null,
            answers:null, ordered:false, daily:false, start:Date.now(), end:Date.now()+120*60000,
            exam:{planId:'english-full', scoreOf:{}, sectionOf:{}}, examSubmitted:false,
            pausedRemainMs:null, lastSeenAt:Date.now(), date:new Date().toISOString().slice(0,10)
          };
          localStorage.setItem('gxzsb.session', JSON.stringify(draft));
        }""")
        await goto_start(pg, "english-full")
        draftVisible = await pg.evaluate("() => !!document.querySelector('.exam-draft-card')")
        startBtn = await pg.evaluate("() => !!document.querySelector('[data-act=\"exam\"][data-plan=\"english-full\"]')")
        log(not draftVisible, f"[{label}] 残缺英语草稿（5/40）考前页隐藏「继续考试」卡（实际 visible={draftVisible}）")
        if draftVisible: fails.append(f"{label} 残缺草稿未隐藏")
        log(startBtn, f"[{label}] 底部「开始考试」主按钮仍在，可重新完整组卷")
        if not startBtn: fails.append(f"{label} 缺开始按钮")
        await pg.screenshot(path=os.path.join(SHOT, f"draft-guard-{label}-broken.png"))
    except Exception as e:
        fails.append(f"{label}/A EXC {e!r}"); print(f"  FAIL [{label}/A] {e!r}")
    finally:
        await ctx.close()

    # 场景 B：真实开考 math-full → 暂停 → 再进考前页，完整草稿（23）应保留继续卡
    ctx = await browser.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile,
                                     device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{label}/B] {e}"))
    try:
        await pg.goto(BASE, wait_until="domcontentloaded", timeout=45000)
        await pg.wait_for_function(
            "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
            timeout=60000)
        await pg.wait_for_timeout(400)
        await goto_start(pg, "math-full")
        await click_visible(pg, '[data-act="exam"][data-plan="math-full"]')
        await pg.wait_for_selector(".practice-wrap", timeout=30000)
        await pg.wait_for_function(
            "() => window.__debug.state.session && window.__debug.state.session.exam && window.__debug.state.session.q.length===23",
            timeout=20000)
        await pg.wait_for_timeout(400)
        await click_visible(pg, "[data-act=pause-exam]")
        await pg.wait_for_selector(".exam-card-v2", timeout=10000)
        await pg.wait_for_timeout(400)
        await goto_start(pg, "math-full")
        draft = await pg.evaluate("""() => {
          const c = document.querySelector('.exam-draft-card');
          return { visible: !!c, text: c ? c.innerText.replace(/\\n/g,' ') : '' };
        }""")
        log(draft["visible"] and "23" in draft["text"],
            f"[{label}] 完整暂停草稿（23 题）保留「继续考试」卡（visible={draft['visible']}, text={draft['text'][:60]}）")
        if not (draft["visible"] and "23" in draft["text"]):
            fails.append(f"{label} 完整草稿被误隐藏 {draft}")
        await pg.screenshot(path=os.path.join(SHOT, f"draft-guard-{label}-ok.png"))
    except Exception as e:
        fails.append(f"{label}/B EXC {e!r}"); print(f"  FAIL [{label}/B] {e!r}")
    finally:
        await ctx.close()

async def main():
    os.makedirs(SHOT, exist_ok=True)
    fails, errs = [], []
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run(browser, {"width":1280,"height":900}, False, "desktop", fails, errs)
        await run(browser, {"width":390,"height":844}, True, "mobile", fails, errs)
        await browser.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append("JS")
    print("\n" + ("EXAM-DRAFT-GUARD SMOKE PASSED" if not fails else "EXAM-DRAFT-GUARD SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
