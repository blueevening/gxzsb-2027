#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# P2 解析去重端到端冒烟（fix/normans-v519）：练习解析「⚡ 分步速览」与「评分要点」重复时，渲染层外层过滤。
#  - nm101(calc，有 scorePoints 且 steps 由其派生重复)：过滤后不渲染“分步速览”，评分要点仍在、无【第一步】前缀重复；
#  - m01(single，无 scorePoints)：分步速览原样保留（不误删主流单选题讲解）；
#  - 移动 390 解析面板零溢出；无严重 JS 错误。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def submit_fill(pg, qid, val):
    await pg.evaluate(f"()=>window.__debug.startSession({{ids:['{qid}'],limit:1,title:'dedup'}})")
    await pg.wait_for_timeout(450)
    await pg.fill("#fillInput", val)
    await pg.wait_for_timeout(150)
    try:
        await pg.click('[data-act="submit"]', timeout=3000)
    except Exception:
        await pg.evaluate("()=>{const b=document.querySelector('[data-act=\"submit\"]'); if(b) b.click();}")
    await pg.wait_for_timeout(750)

async def submit_single(pg, qid):
    await pg.evaluate(f"()=>window.__debug.startSession({{ids:['{qid}'],limit:1,title:'dedup'}})")
    await pg.wait_for_timeout(450)
    ans = await pg.evaluate(f"()=>String(window.STUDY_DATA.questions.find(x=>x.id==='{qid}').answer)")
    clicked = await pg.evaluate(f"""()=>{{
      const ans={ans!r};
      const b=[...document.querySelectorAll('.practice-wrap [data-act="pick"]')].find(x=>x.dataset.opt===ans);
      if(b){{b.click();return true;}} return false;
    }}""")
    await pg.wait_for_timeout(150)
    try:
        await pg.click('[data-act="submit"]', timeout=3000)
    except Exception:
        await pg.evaluate("()=>{const b=document.querySelector('[data-act=\"submit\"]'); if(b) b.click();}")
    await pg.wait_for_timeout(750)
    return clicked

async def run_ctx(b, viewport, mobile, label, fails):
    ctx = await b.new_context(viewport=viewport, is_mobile=mobile, has_touch=mobile,
                              device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
        timeout=60000)
    await pg.wait_for_timeout(350)

    # 场景 A：nm101 重复题（桌面 + 移动都跑）
    await submit_fill(pg, "nm101", "x^3+x^2+x+C")
    await pg.wait_for_function("() => document.body.innerText.includes('评分要点')", timeout=8000)
    # 精确限定解析面板 .explain-body（提交后即时反馈块 done 的参考答案摘要另含 steps，不在本次去重范围）
    exp1 = await pg.evaluate("()=>{const e=document.querySelector('.explain-body');return e?e.textContent:'';}")
    log("评分要点" in exp1, "解析面板评分要点仍展示（nm101）")
    if "评分要点" not in exp1: fails.append(label + ":points-missing")
    log("分步速览" not in exp1, "解析面板重复的「⚡ 分步速览」标题已隐藏（nm101 全被评分要点覆盖）")
    if "分步速览" in exp1: fails.append(label + ":steps-not-hidden")
    overflow = await pg.evaluate("()=>document.documentElement.scrollWidth-window.innerWidth")
    log(overflow <= 1, f"[{label}] 解析面板无横向溢出（{overflow}px）")
    if overflow > 1: fails.append(label + ":overflow")
    await pg.screenshot(path=os.path.join(SHOT, f"explain-dedup-{label}-nm101.png"), full_page=True)

    if not mobile:
        # 场景 B：m01 无 scorePoints，分步速览必须保留
        clicked = await submit_single(pg, "m01")
        log(clicked, "m01 单选正确项已点选")
        if not clicked: fails.append("desktop:m01-click")
        await pg.wait_for_timeout(400)
        t2 = await pg.inner_text("body")
        log("分步速览" in t2, "无 scorePoints 的 m01「分步速览」原样保留")
        if "分步速览" not in t2: fails.append("desktop:steps-lost")
        await pg.screenshot(path=os.path.join(SHOT, "explain-dedup-desktop-m01.png"), full_page=True)

    log(not errs, f"[{label}] 无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append(label + ":js")
    await ctx.close()

async def main():
    fails = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run_ctx(b, {"width": 1280, "height": 900}, False, "desktop", fails)
        await run_ctx(b, {"width": 390, "height": 844}, True, "mobile", fails)
        await b.close()
    print("\n" + ("EXPLAIN-STEPS-DEDUP SMOKE PASSED" if not fails else "EXPLAIN-STEPS-DEDUP SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
