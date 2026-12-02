#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# P1 normAns 合并安全版 端到端冒烟（本地修复分支 fix/normans-v519）：
# 真实练习 submitQ -> matchAns 路径，验证：
#  1) Unicode 上标 + 小写常数等 accept 未覆盖的等价写法判对（旧弱版 normAns 会误判错）；
#  2) 常见 ASCII 幂 + 小写写法判对；
#  3) 错误答案判错（防判分恒真）；
#  4) 桌面 1280 / 移动 390 双端无横向溢出、无严重 JS 错误。
# 符号级等价（− × ÷ √ π frac 等）由 scripts/smoke.js [6.5] 纯函数断言覆盖，本脚本聚焦端到端判分。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
QID = "mf25"  # 高等数学 fill：answer="x²+C"，accept=["x^2+C","x2+C"]

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def answer_one(pg, val, expect_ok):
    await pg.evaluate(f"""() => window.__debug.startSession({{ids:['{QID}'], limit:1, title:'normAns冒烟'}})""")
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
      return {{result: s.results['{QID}'], submitted: s.submitted}};
    }}""")

async def run(browser, vp, mobile, label, fails, errs):
    ctx = await browser.new_context(
        viewport=vp, is_mobile=mobile, has_touch=mobile,
        device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{label}] {e}"))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
        timeout=60000)
    await pg.wait_for_timeout(350)

    meta = await pg.evaluate(f"""() => {{
      const q = window.STUDY_DATA.questions.find(x=>x.id==='{QID}');
      return q ? {{type:q.type, answer:String(q.answer), accept:(q.accept||[]).length}} : null;
    }}""")
    meta_ok = bool(meta) and meta["type"] == "fill" and "²" in meta["answer"] and meta["accept"] >= 1
    log(meta_ok, f"[{label}] {QID} 数据前置 type={meta and meta['type']} answer={meta and meta['answer']} accept={meta and meta['accept']}")
    if not meta_ok:
        fails.append(f"{label} 数据前置失败（题库 id/字段漂移）")
        await ctx.close()
        return

    # 1) Unicode 上标 + 小写常数 c：accept 仅含大写 C 的 ASCII 变体，旧弱版会因 ²/C 差异误判
    r1 = await answer_one(pg, "x²+c", True)
    log(r1["result"] is True, f"[{label}] 填「x²+c」(Unicode上标+小写常数) → results={r1['result']}（期望 True）")
    if r1["result"] is not True:
        fails.append(f"{label} Unicode 等价写法未判对")
    if label == "desktop":
        await pg.screenshot(path=os.path.join(SHOT, "math-normans-mf25.png"), full_page=False)

    # 2) 常见 ASCII 幂 + 小写常数
    r2 = await answer_one(pg, "x^2+c", True)
    log(r2["result"] is True, f"[{label}] 填「x^2+c」(ASCII幂+小写) → results={r2['result']}（期望 True）")
    if r2["result"] is not True:
        fails.append(f"{label} ASCII 小写写法未判对")

    # 3) 错误答案防恒真（常数 D ≠ C）
    r3 = await answer_one(pg, "x²+D", False)
    log(r3["result"] is False, f"[{label}] 填「x²+D」(错误常数) → results={r3['result']}（期望 False）")
    if r3["result"] is not False:
        fails.append(f"{label} 错误答案未判错（防恒真失效）")

    overflow = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    log(overflow <= 1, f"[{label}] 无横向溢出（{overflow}px）")
    if overflow > 1:
        fails.append(f"{label} 横向溢出 {overflow}px")

    await ctx.close()

async def main():
    fails, errs = [], []
    os.makedirs(SHOT, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(
            executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run(b, {"width": 1280, "height": 900}, False, "desktop", fails, errs)
        await run(b, {"width": 390, "height": 844}, True, "mobile", fails, errs)
        await b.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs:
        fails.append("JS")
    print("\n" + ("MATH-NORMANS SMOKE PASSED" if not fails else "MATH-NORMANS SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
