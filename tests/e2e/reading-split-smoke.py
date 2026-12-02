#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #24 阅读题左右分屏 端到端冒烟（本地 wip）：
# 桌面 1280：.reading-split=grid，左文章列/右子题列左右排列，子题选项齐全，无横向溢出；
# 移动 390：单列上下（display:block，文章在子题上方），无溢出；
# 交互：桌面点击首个子题选项可选中（验证外层包裹未破坏事件委托）；无 JS 错误。
import asyncio, os, sys
from playwright.async_api import async_playwright
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def run_ctx(p, viewport, mobile, tag, fails):
    b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
        args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
    kw = {"viewport": viewport}
    if mobile: kw.update(is_mobile=True, has_touch=True, device_scale_factor=2)
    ctx = await b.new_context(**kw)
    pg = await ctx.new_page()
    errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions.length>=2391", timeout=60000)
    rid = await pg.evaluate("""() => {
      const q = window.STUDY_DATA.questions.find(x => x.type==='reading' && Array.isArray(x.subQuestions) && x.subQuestions.length>=5 && x.passage);
      return q ? q.id : null;
    }""")
    log(bool(rid), f"[{tag}] 选用阅读大题 {rid}")
    if not rid:
        fails.append(f"{tag} 无可用阅读题"); await ctx.close(); await b.close(); return
    await pg.evaluate(f"() => window.__debug.startSession({{ids:['{rid}'], limit:1, title:'阅读分屏冒烟'}})")
    await pg.wait_for_timeout(500)
    await pg.evaluate("() => { if(window.__debug&&window.__debug.state) window.__debug.state.practiceMode='test'; }")
    await pg.wait_for_timeout(200)

    layout = await pg.evaluate("""() => {
      const split = document.querySelector('.reading-split');
      const l = document.querySelector('.reading-passage-col');
      const r = document.querySelector('.reading-questions-col');
      if (!split || !l || !r) return {missing:true};
      const cs = getComputedStyle(split);
      const lb = l.getBoundingClientRect(), rb = r.getBoundingClientRect();
      const opts = document.querySelectorAll('.reading-questions-col .opt').length;
      return {display:cs.display, lLeft:lb.left, lRight:lb.right, lTop:lb.top, lBottom:lb.bottom,
              rLeft:rb.left, rTop:rb.top, rBottom:rb.bottom, opts,
              overflow: document.documentElement.scrollWidth - window.innerWidth};
    }""")
    print(f"  [{tag}] 布局:", layout)
    if layout.get("missing"):
        log(False, f"[{tag}] 缺少 .reading-split 结构"); fails.append(f"{tag} 结构缺失")
    else:
        if mobile:
            ok = layout["display"] == "block" and layout["lBottom"] <= layout["rTop"] + 2
            log(ok, f"[{tag}] 移动单列上下（display={layout['display']}，文章底={layout['lBottom']:.0f} ≤ 子题顶={layout['rTop']:.0f}）")
            if not ok: fails.append(f"{tag} 移动未单列")
        else:
            ok = layout["display"] == "grid" and layout["rLeft"] >= layout["lRight"] - 2 and layout["opts"] >= 20
            log(ok, f"[{tag}] 桌面左右分栏（display={layout['display']}，左列右缘={layout['lRight']:.0f} ≤ 右列左缘={layout['rLeft']:.0f}，选项数={layout['opts']}）")
            if not ok: fails.append(f"{tag} 桌面未左右分栏")
        log(layout["overflow"] <= 1, f"[{tag}] 无横向溢出（超出 {layout['overflow']}px）")
        if layout["overflow"] > 1: fails.append(f"{tag} 溢出")

    if not mobile:
        # 事件委托回归：点第一个子题选项
        await pg.evaluate("""() => { const o=document.querySelector('.reading-questions-col [data-act="pick"][data-opt^="sq0_"]'); if(o) o.click(); }""")
        await pg.wait_for_timeout(250)
        selected = await pg.evaluate("() => !!document.querySelector('.reading-questions-col .opt.is-selected')")
        log(selected, "桌面点击首个子题选项出现选中态（包裹未破坏事件）")
        if not selected: fails.append("阅读子题点击失效")
    await pg.screenshot(path=os.path.join(SHOT, f"reading-split-{tag}.png"))
    log(not errs, f"[{tag}] 无 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append(f"{tag} JS")
    await ctx.close(); await b.close()

async def main():
    os.makedirs(SHOT, exist_ok=True)
    fails=[]
    async with async_playwright() as p:
        await run_ctx(p, {"width":1280,"height":900}, False, "desktop", fails)
        await run_ctx(p, {"width":390,"height":844}, True, "mobile", fails)
    print("\n" + ("READING-SPLIT SMOKE PASSED" if not fails else "READING-SPLIT SMOKE FAILED: "+"; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
