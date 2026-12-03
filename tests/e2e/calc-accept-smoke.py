#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.3.6 calc 主观计算题 accept 数据修复 端到端冒烟：
# 练习模式真实 submitQ -> matchAns 路径（calc 题在模考走自评，不自动判，故只测练习）。
# 对 mc15/mx18/mx31/mx32/mcx1/mx35 六题：
#  1) 修复后的主流等价正确写法（ASCII/Unicode/带括号/数值）判 results=True；
#  2) 典型概念错答 / 旧错误白名单形式判 results=False（防误收）；
#  3) 桌面1280 + 移动390 双端无横向溢出、无 pageerror。
# 纯函数归一匹配由 /tmp/verify-calc-norm.js 与 scripts/smoke.js 覆盖，本脚本聚焦浏览器端到端判分。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)

# id, 应判对写法, 应判错写法（含旧错误 accept 归一形式与典型概念错答）
CASES = [
    {"id": "mc15", "ok": ["1/3sin(3x)+C", "sin(3x)/3+C", "(1/3)sin(3x)+C"],
     "bad": ["sin(3x)+C", "-1/3sin(3x)+C", "cos(3x)/3+C"]},
    {"id": "mx18", "ok": ["2x/(x²+1)", "2x/(x^2+1)", "(2x)/(x²+1)"],
     "bad": ["(2x/x^2)+1", "1/(x²+1)", "2x/(x²)"]},
    {"id": "mx31", "ok": ["(x+1)^3/3+C", "(x+1)³/3+C", "((x+1)^3)/3+C"],
     "bad": ["(x+1)^3+C", "(x+1)^2/2+C", "(x+1)^(frac{3}{3})+C"]},
    {"id": "mx32", "ok": ["-1/2cos(2x)+C", "-cos(2x)/2+C", "-0.5cos(2x)+C"],
     "bad": ["1/2cos(2x)+C", "-cos(2x)+C", "sin(2x)/2+C"]},
    {"id": "mcx1", "ok": ["1/√(1+x²)", "1/sqrt(1+x^2)", "1/(sqrt(1+x²))"],
     "bad": ["1/(1+x²)", "1/sqrt(1)+x²", "1/(x+√(1+x²))"]},
    {"id": "mx35", "ok": ["1/2ln(1+x²)+C", "(1/2)ln(1+x²)+C", "0.5ln(1+x²)+C"],
     "bad": ["ln(1+x²)+C", "ln(1+x²/2)+C", "1/2ln|x|+C"]},
]

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def answer_one(pg, qid, val):
    await pg.evaluate(f"""() => window.__debug.startSession({{ids:['{qid}'], limit:1, title:'calc-accept冒烟'}})""")
    await pg.wait_for_timeout(420)
    await pg.fill("#fillInput", val)
    await pg.wait_for_timeout(120)
    try:
        await pg.click('[data-act="submit"]', timeout=3000)
    except Exception:
        await pg.evaluate("()=>{ const b=document.querySelector('[data-act=\"submit\"]'); if(b) b.click(); }")
    await pg.wait_for_timeout(620)
    return await pg.evaluate(f"""() => {{
      const s = window.__debug.state.session;
      return {{result: s.results['{qid}'], submitted: s.submitted}};
    }}""")

async def run(browser, vp, mobile, label, fails, errs):
    ctx = await browser.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile,
                                     device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{label}] {e}"))
    await pg.goto(BASE, wait_until="domcontentloaded", timeout=60000)
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2400",
        timeout=60000)
    await pg.wait_for_timeout(350)

    for c in CASES:
        qid = c["id"]
        meta = await pg.evaluate(f"""() => {{
          const q = window.STUDY_DATA.questions.find(x=>x.id==='{qid}');
          return q ? {{type:q.type, answer:String(q.answer), accept:(q.accept||[]).slice()}} : null;
        }}""")
        meta_ok = bool(meta) and meta["type"] == "calc" and len(meta["accept"]) >= 3
        log(meta_ok, f"[{label}] {qid} 数据前置 type={meta and meta['type']} accept={meta and len(meta['accept'])}")
        if not meta_ok:
            fails.append(f"{label} {qid} 数据前置失败（id/type/accept 漂移）")
            continue
        for val in c["ok"]:
            r = await answer_one(pg, qid, val)
            log(r["result"] is True, f"[{label}] {qid} 填「{val}」→ results={r['result']}（期望 True）")
            if r["result"] is not True:
                fails.append(f"{label} {qid} 正确写法未判对: {val}")
            if label == "desktop" and val == c["ok"][0]:
                await pg.screenshot(path=os.path.join(SHOT, f"calc-accept-{qid}.png"), full_page=False)
        for val in c["bad"]:
            r = await answer_one(pg, qid, val)
            log(r["result"] is False, f"[{label}] {qid} 填「{val}」→ results={r['result']}（期望 False）")
            if r["result"] is not False:
                fails.append(f"{label} {qid} 错误写法未判错（白名单误收）: {val}")

    overflow = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    log(overflow <= 1, f"[{label}] 无横向溢出（{overflow}px）")
    if overflow > 1:
        fails.append(f"{label} 横向溢出 {overflow}px")
    await ctx.close()

async def main():
    fails, errs = [], []
    os.makedirs(SHOT, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run(b, {"width": 1280, "height": 900}, False, "desktop", fails, errs)
        await run(b, {"width": 390, "height": 844}, True, "mobile", fails, errs)
        await b.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs:
        fails.append("JS")
    print("\n" + ("CALC-ACCEPT SMOKE PASSED" if not fails else "CALC-ACCEPT SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
