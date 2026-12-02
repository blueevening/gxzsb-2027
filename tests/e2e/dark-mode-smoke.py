#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #24 深色模式严格适配冒烟（本地 wip）：
# 桌面 1280 + 移动 390，注入 gxzsb.theme="dark"，断言：
#  data-theme=dark、CSS 变量 --bg=#121212/--card=#1e1e1e、body 背景 rgb(18,18,18)、
#  可见 topbar/tabbar 半透明底色基于新色、无横向溢出、无 JS 错误；截图供目检。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
INIT_DARK = 'localStorage.setItem("gxzsb.theme", JSON.stringify("dark"));'

def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

CHECK_JS = """() => {
  const cs = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const vis = (el) => { if (!el) return false; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && r.height > 0 && r.width > 0; };
  const rgb = (c) => { const m = (c||"").match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/); return m ? [+m[1],+m[2],+m[3]] : null; };
  const bodyRgb = rgb(body.backgroundColor);
  const tb = document.querySelector(".topbar");
  const tab = document.querySelector(".tabbar");
  const tbRgb = vis(tb) ? rgb(getComputedStyle(tb).backgroundColor) : null;
  const tabRgb = vis(tab) ? rgb(getComputedStyle(tab).backgroundColor) : null;
  const near = (c, v, tol=3) => !!c && Math.abs(c[0]-v)<=tol && Math.abs(c[1]-v)<=tol && Math.abs(c[2]-v)<=tol;
  return {
    theme: document.documentElement.getAttribute("data-theme"),
    bg: cs.getPropertyValue("--bg").trim().toLowerCase(),
    card: cs.getPropertyValue("--card").trim().toLowerCase(),
    bodyDark: near(bodyRgb, 18),
    topbarOk: tbRgb ? near(tbRgb, 18) : null,
    tabbarOk: tabRgb ? near(tabRgb, 30) : null,
    overflowX: document.documentElement.scrollWidth - window.innerWidth,
    topbarVisible: vis(tb), tabbarVisible: vis(tab)
  };
}"""

async def run_ctx(browser, name, width, height, mobile, fails, errs):
    ctx = await browser.new_context(viewport={"width": width, "height": height},
        is_mobile=mobile, has_touch=mobile, device_scale_factor=2 if mobile else 1)
    await ctx.add_init_script(INIT_DARK)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{name}] {e}"))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
    await pg.wait_for_timeout(500)

    r = await pg.evaluate(CHECK_JS)
    print(f"  [{name}] 首页:", r)
    log(r["theme"] == "dark", f"[{name}] data-theme=dark")
    log(r["bg"] == "#121212", f"[{name}] --bg=#121212（实际 {r['bg']}）")
    log(r["card"] == "#1e1e1e", f"[{name}] --card=#1e1e1e（实际 {r['card']}）")
    log(r["bodyDark"], f"[{name}] body 背景为 #121212")
    if r["topbarVisible"]:
        log(r["topbarOk"] is True, f"[{name}] topbar 底色基于 #121212")
    if r["tabbarVisible"]:
        log(r["tabbarOk"] is True, f"[{name}] tabbar 底色基于 #1e1e1e")
    log(r["overflowX"] <= 1, f"[{name}] 首页无横向溢出（{r['overflowX']}px）")
    if r["theme"] != "dark" or r["bg"] != "#121212" or r["card"] != "#1e1e1e" or not r["bodyDark"] or r["overflowX"] > 1:
        fails.append(f"{name}-home")

    await pg.screenshot(path=os.path.join(SHOT, f"dark-{name}-home.png"))

    # 进入练习页，验证深色做题态 + 无溢出
    await pg.evaluate("() => window.__debug.startSession({subject:'英语', limit:5, title:'深色冒烟'})")
    await pg.wait_for_timeout(700)
    pr = await pg.evaluate(CHECK_JS)
    log(pr["overflowX"] <= 1, f"[{name}] 练习页无横向溢出（{pr['overflowX']}px）")
    log(pr["bodyDark"], f"[{name}] 练习页 body 仍为 #121212")
    if pr["overflowX"] > 1 or not pr["bodyDark"]:
        fails.append(f"{name}-practice")
    await pg.screenshot(path=os.path.join(SHOT, f"dark-{name}-practice.png"))
    await ctx.close()

async def main():
    fails, errs = [], []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
        await run_ctx(b, "desktop", 1280, 900, False, fails, errs)
        await run_ctx(b, "mobile", 390, 844, True, fails, errs)
        await b.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append("js")
    print("\n" + ("DARK-MODE SMOKE PASSED" if not fails else "DARK-MODE SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
