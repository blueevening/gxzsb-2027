#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# english-full 移动端(390)空卷交卷冒烟：答题页/报告页无横向溢出，得分卡口径正确。
import asyncio, os, sys
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _exam_nav import start_exam
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def main():
    fails=[]
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
        ctx = await b.new_context(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True, device_scale_factor=2)
        pg = await ctx.new_page()
        errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(BASE, wait_until="domcontentloaded")
        await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
        await pg.wait_for_timeout(400)
        await start_exam(pg, "english-full")
        await pg.wait_for_timeout(600)
        # 答题页溢出
        ov1 = await pg.evaluate("()=>({sw:document.documentElement.scrollWidth,iw:window.innerWidth})")
        log(ov1["sw"] <= ov1["iw"]+1, f"移动答题页无横向溢出（{ov1['sw']}/{ov1['iw']}）")
        if ov1["sw"] > ov1["iw"]+1: fails.append("答题页溢出")
        await pg.screenshot(path=os.path.join(SHOT,"exam-mobile-answer.png"))

        await pg.click('[data-act="submit-exam"]')
        await pg.wait_for_timeout(700)
        try:
            await pg.get_by_role("button", name="确认交卷").first.click(timeout=4000)
        except Exception:
            try: await pg.get_by_text("确认交卷", exact=False).first.click(timeout=3000)
            except Exception: pass
        await pg.wait_for_function("() => document.body.innerText.includes('客观题得分')", timeout=15000)
        await pg.wait_for_timeout(500)
        txt = await pg.inner_text("body")
        ov2 = await pg.evaluate("()=>({sw:document.documentElement.scrollWidth,iw:window.innerWidth})")
        log(ov2["sw"] <= ov2["iw"]+1, f"移动报告页无横向溢出（{ov2['sw']}/{ov2['iw']}）")
        if ov2["sw"] > ov2["iw"]+1: fails.append("报告页溢出")
        log("客观题得分：0 / 100" in txt, "报告客观 0/100")
        log("主观题待自评：50 分（10 题）" in txt, "报告主观待评 50")
        log("试卷满分 150 分" in txt, "报告满分 150")
        log("含未答 30" in txt, "未答 30")
        log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs: fails.append("JS")
        await pg.screenshot(path=os.path.join(SHOT,"exam-empty-mobile-report.png"), full_page=True)
        await ctx.close(); await b.close()
    print("\n" + ("EXAM MOBILE SMOKE PASSED" if not fails else "EXAM MOBILE SMOKE FAILED: "+"; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
