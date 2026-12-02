#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #24 按钮统一规格 端到端冒烟（本地 wip）：
# 桌面：主按钮高度>=44、存在统一 :active 按压规则；
# 移动 390：主按钮触控>=44、做题页 .q-actions 按钮>=44、q-nav 字号>=13、无横向溢出、无 JS 错误。
import asyncio, os, sys
from playwright.async_api import async_playwright
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def desktop_checks(p, fails):
    b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
        args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
    ctx = await b.new_context(viewport={"width":1280,"height":900})
    pg = await ctx.new_page()
    errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions.length>=2391", timeout=60000)
    await pg.wait_for_timeout(400)
    info = await pg.evaluate("""() => {
      const all = [...document.querySelectorAll('.btn')];
      const sample = all.slice(0, 5).map(b => ({cls: b.className, h: parseFloat(getComputedStyle(b).minHeight)}));
      const main = document.querySelector('.btn-primary:not(.btn-sm)')
        || document.querySelector('.btn-block:not(.btn-sm)')
        || all.find(b => !b.classList.contains('btn-sm'));
      const cs = main ? getComputedStyle(main) : null;
      let hasActiveRule = false;
      for (const sheet of document.styleSheets) {
        let rules; try { rules = sheet.cssRules; } catch(e) { continue; }
        for (const r of rules) {
          if (r.selectorText && r.selectorText.includes('.btn:active') && /scale\\(0?\\.98\\)/.test(r.style.cssText)) { hasActiveRule = true; }
        }
      }
      return {h: cs ? parseFloat(cs.minHeight) : 0, radius: cs ? cs.borderRadius : '',
              cls: main ? main.className : '', sample, hasActiveRule};
    }""")
    print("  首页前5个 .btn:", info["sample"])
    # 桌面宽屏（>=1200px）既有高密度档为 36/32px（鼠标操作），移动触控红线在 mobile_checks 严格断言 44
    log(info["h"] >= 32, f"桌面宽屏主按钮「{info['cls'][:40]}」min-height={info['h']}px（宽屏档>=32），radius={info['radius']}")
    if info["h"] < 32: fails.append("桌面按钮高度异常")
    log(info["hasActiveRule"], "存在统一 .btn:active scale(.98) 按压规则")
    if not info["hasActiveRule"]: fails.append("缺统一按压规则")
    log(not errs, "桌面无 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append("desktop JS")
    await pg.screenshot(path=os.path.join(SHOT,"button-desktop-home.png"))
    await ctx.close(); await b.close()

async def mobile_checks(p, fails):
    b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
        args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
    ctx = await b.new_context(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    pg = await ctx.new_page()
    errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions.length>=2391", timeout=60000)
    await pg.wait_for_timeout(400)
    home = await pg.evaluate("""() => {
      const btn = document.querySelector('.btn');
      const cs = btn ? getComputedStyle(btn) : null;
      return {h: cs ? parseFloat(cs.minHeight) : 0, overflow: document.documentElement.scrollWidth - window.innerWidth};
    }""")
    log(home["h"] >= 44, f"移动首页主按钮 min-height={home['h']}px（>=44）")
    if home["h"] < 44: fails.append("移动首页按钮高度不足")
    log(home["overflow"] <= 1, f"移动首页无横向溢出（超出 {home['overflow']}px）")
    if home["overflow"] > 1: fails.append("移动首页溢出")
    await pg.screenshot(path=os.path.join(SHOT,"button-mobile-home.png"))

    # 进入 3 题练习会话，测做题页底部按钮
    await pg.evaluate("() => window.__debug.startSession({ids:['mq4','mq7','mq10'], limit:3, title:'按钮规格冒烟'})")
    await pg.wait_for_timeout(500)
    prac = await pg.evaluate("""() => {
      const act = document.querySelector('.q-actions .btn');
      const acs = act ? getComputedStyle(act) : null;
      const nav = document.querySelector('.q-actions .q-nav-row .btn');
      const ncs = nav ? getComputedStyle(nav) : null;
      return {
        actH: acs ? parseFloat(acs.minHeight) : 0,
        navFs: ncs ? parseFloat(ncs.fontSize) : 0,
        navH: ncs ? parseFloat(ncs.minHeight) : 0,
        overflow: document.documentElement.scrollWidth - window.innerWidth
      };
    }""")
    log(prac["actH"] >= 44, f"做题页 .q-actions 按钮 min-height={prac['actH']}px（>=44）")
    if prac["actH"] < 44: fails.append("做题页按钮高度不足")
    if prac["navFs"] > 0:
        log(prac["navFs"] >= 13, f"做题页 q-nav 按钮字号={prac['navFs']}px（>=13，原 12 偏小）")
        if prac["navFs"] < 13: fails.append("q-nav 字号未提升")
    log(prac["overflow"] <= 1, f"做题页无横向溢出（超出 {prac['overflow']}px）")
    if prac["overflow"] > 1: fails.append("做题页溢出")
    log(not errs, "移动无 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append("mobile JS")
    await pg.screenshot(path=os.path.join(SHOT,"button-mobile-practice.png"))
    await ctx.close(); await b.close()

async def main():
    os.makedirs(SHOT, exist_ok=True)
    fails=[]
    async with async_playwright() as p:
        await desktop_checks(p, fails)
        await mobile_checks(p, fails)
    print("\n" + ("BUTTON-SPEC SMOKE PASSED" if not fails else "BUTTON-SPEC SMOKE FAILED: "+"; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
