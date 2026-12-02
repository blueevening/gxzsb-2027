#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #37 填空 accept 白名单数据修复 端到端冒烟（本地分支 fix/normans-v519）：
# 真实练习 submitQ -> matchAns 路径，验证 mf16/mr15/mf10 三道 fill：
#  1) 修正后的正确等价写法（ASCII 幂 / Unicode 上标 / 带括号标准式 / 宽松数值变体）判对；
#  2) 历史错误白名单形式（x^(frac{4}{4})、(frac{2x}{1})+x^2 等错误嵌套/错位拼接）修正后判错；
#  3) 错误常数（x⁴+C）判错，防判分恒真；
#  4) 桌面 1280 / 移动 390 双端无横向溢出、无严重 JS 错误。
# 纯函数层（normAns 归一 + matchAns 严格相等）由 scripts/smoke.js [6.6] 覆盖，本脚本聚焦浏览器端到端判分。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")

# id, 答案关键片段, accept 最少条数, 应判对的写法, 应判错的写法（含旧错误白名单）
CASES = [
    {"id": "mf16", "key": "x⁴", "acceptMin": 3,
     "ok": ["x^4/4+C", "x⁴/4+C"],
     "bad": ["x^(frac{4}{4})+C", "x⁴+C"]},
    {"id": "mr15", "key": "x²", "acceptMin": 4,
     "ok": ["0.5x^2+C", "x²/2+C"],
     "bad": ["x^(frac{2}{2})+C"]},
    {"id": "mf10", "key": "2x", "acceptMin": 4,
     "ok": ["2x/(1+x²)", "frac{2x}{x²+1}"],
     "bad": ["(frac{2x}{1})+x^2"]},
]

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def answer_one(pg, qid, val):
    await pg.evaluate(f"""() => window.__debug.startSession({{ids:['{qid}'], limit:1, title:'accept冒烟'}})""")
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

    for c in CASES:
        qid = c["id"]
        meta = await pg.evaluate(f"""() => {{
          const q = window.STUDY_DATA.questions.find(x=>x.id==='{qid}');
          return q ? {{type:q.type, answer:String(q.answer), accept:(q.accept||[]).slice()}} : null;
        }}""")
        meta_ok = bool(meta) and meta["type"] == "fill" and c["key"] in meta["answer"] \
            and len(meta["accept"]) >= c["acceptMin"] \
            and not any("^(frac" in a or "(frac{" in a for a in meta["accept"])
        log(meta_ok, f"[{label}] {qid} 数据前置 type={meta and meta['type']} answer={meta and meta['answer']} accept={meta and len(meta['accept'])}")
        if not meta_ok:
            fails.append(f"{label} {qid} 数据前置失败（id/字段/accept 漂移或错误嵌套残留）")
            continue

        for val in c["ok"]:
            r = await answer_one(pg, qid, val)
            log(r["result"] is True, f"[{label}] {qid} 填「{val}」→ results={r['result']}（期望 True）")
            if r["result"] is not True:
                fails.append(f"{label} {qid} 正确写法未判对: {val}")
            if label == "desktop" and val == c["ok"][0]:
                await pg.screenshot(path=os.path.join(SHOT, f"math-accept-{qid}.png"), full_page=False)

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
        b = await p.chromium.launch(
            executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run(b, {"width": 1280, "height": 900}, False, "desktop", fails, errs)
        await run(b, {"width": 390, "height": 844}, True, "mobile", fails, errs)
        await b.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs:
        fails.append("JS")
    print("\n" + ("MATH-ACCEPT SMOKE PASSED" if not fails else "MATH-ACCEPT SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
