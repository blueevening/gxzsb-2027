#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #38 今日30题空态阻断 + #40 选题均衡 + #39 筛选跨科目隔离 端到端冒烟（本地分支 fix/normans-v519）
# 覆盖：
#  1) 全新会话点「今日30题」→ 进入练习、恰好 30 题、无空态、五科覆盖≥4、无 JS 错误；
#  2) 预置当天失效 gxzsb.daily30 缓存（旧版本 id 被替换）→ 点 daily 自动重建 30 题，不再「没有可练习的题目」；
#  3) #39 英语选「阅读填空」后回题库进高等数学 → 题型筛选自动清洗（不再残留致 0 题），顺序练习题数>0；
#  4) 桌面 1280 / 移动 390 双端零横向溢出。
import asyncio, os, sys, json
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
FIVE = ["高等数学", "英语", "电工电子技术基础", "C语言程序设计", "计算机网络基础"]

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def click_visible(pg, sel):
    await pg.evaluate(f"""() => {{
      const els=[...document.querySelectorAll({json.dumps(sel)})];
      const v=els.find(e=>e.offsetParent!==null)||els[0];
      if(v) v.click();
    }}""")

async def goto_bank_subject(pg, subject):
    await click_visible(pg, "[data-nav=bank]")
    await pg.wait_for_timeout(650)
    await pg.evaluate(f"""() => {{
      const b=[...document.querySelectorAll('[data-act=subject]')].find(x=>x.getAttribute('data-name')==={json.dumps(subject)});
      if(b) b.click();
    }}""")
    await pg.wait_for_timeout(1100)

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
    await pg.wait_for_timeout(1200)

    # 1) 全新会话点今日30题
    await pg.evaluate("() => { const b=[...document.querySelectorAll('[data-act=daily]')][0]; if(b) b.click(); }")
    await pg.wait_for_timeout(1500)
    r1 = await pg.evaluate("""() => {
      const s = window.__debug.state.session;
      const subs = s ? [...new Set(s.q.map(q=>q.subject))] : [];
      return { route: window.__debug.state.route, qlen: s ? s.q.length : 0, daily: !!(s&&s.daily),
               empty: !!document.querySelector('.empty'), subs };
    }""")
    log(r1["route"] == "practice" and r1["qlen"] == 30 and r1["daily"] and not r1["empty"],
        f"[{label}] 全新点今日30题进入练习 30 题（route={r1['route']}, qlen={r1['qlen']}, empty={r1['empty']}）")
    if not (r1["route"] == "practice" and r1["qlen"] == 30 and not r1["empty"]):
        fails.append(f"{label} 今日30题未正常进入")
    log(len(r1["subs"]) >= 4, f"[{label}] 五科覆盖≥4（实际 {len(r1['subs'])}：{r1['subs']}）")
    if len(r1["subs"]) < 4:
        fails.append(f"{label} 今日30题科目覆盖不足")
    if label == "desktop":
        await pg.screenshot(path=os.path.join(SHOT, "daily-smoke-practice.png"), full_page=False)

    # 2) 失效 daily 缓存自动重建（#38）
    await pg.evaluate("() => { localStorage.removeItem('gxzsb.dailySession'); localStorage.removeItem('gxzsb.session'); }")
    await pg.evaluate("() => { const b=[...document.querySelectorAll('[data-nav=home]')][0]; if(b) b.click(); }")
    await pg.wait_for_timeout(600)
    today = await pg.evaluate("() => { const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }")
    await pg.evaluate(f"""() => {{ localStorage.setItem('gxzsb.daily30', JSON.stringify({{date:{json.dumps(today)}, ids:['GHOST1','GHOST2','GHOST3']}})); }}""")
    await pg.evaluate("() => { const b=[...document.querySelectorAll('[data-act=daily]')][0]; if(b) b.click(); }")
    await pg.wait_for_timeout(1500)
    r2 = await pg.evaluate("""() => {
      const s = window.__debug.state.session;
      const cached = JSON.parse(localStorage.getItem('gxzsb.daily30')||'{}').ids || [];
      return { qlen: s ? s.q.length : 0, empty: !!document.querySelector('.empty'), cached: cached.length,
               allValid: cached.every(id => window.STUDY_DATA.questions.some(q=>q.id===id)) };
    }""")
    log(r2["qlen"] == 30 and not r2["empty"] and r2["cached"] == 30 and r2["allValid"],
        f"[{label}] 失效缓存自动重建 30 有效题（qlen={r2['qlen']}, empty={r2['empty']}, cached={r2['cached']}, valid={r2['allValid']}）")
    if not (r2["qlen"] == 30 and not r2["empty"] and r2["allValid"]):
        fails.append(f"{label} 失效 daily 缓存未恢复")

    # 3) #39 筛选跨科目隔离
    await pg.evaluate("() => { localStorage.removeItem('gxzsb.dailySession'); localStorage.removeItem('gxzsb.session'); }")
    await goto_bank_subject(pg, "英语")
    await pg.evaluate("() => { const c=[...document.querySelectorAll('[data-act=filter][data-kind=type]')].find(x=>x.getAttribute('data-val')==='阅读填空'); if(c) c.click(); }")
    await pg.wait_for_timeout(400)
    await goto_bank_subject(pg, "高等数学")
    r3 = await pg.evaluate("""() => {
      const f = window.__debug.state.filters;
      const p = [...document.querySelectorAll('p')].find(x=>x.textContent.includes('当前筛选'));
      const seq = [...document.querySelectorAll('[data-act=seq-practice]')][0];
      return { ftype: f.type, cur: p ? p.textContent.trim() : '', seqBtn: seq ? seq.textContent.trim() : '' };
    }""")
    log(("阅读填空" not in r3["ftype"]) and "共 459 题" in r3["cur"] and "459题" in r3["seqBtn"],
        f"[{label}] 英语阅读填空切数学自动清洗（ftype={r3['ftype']}, {r3['cur']}, {r3['seqBtn']}）")
    if not ("阅读填空" not in r3["ftype"] and "459" in r3["seqBtn"]):
        fails.append(f"{label} 筛选跨科目残留未修复")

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
    print("\n" + ("DAILY SMOKE PASSED" if not fails else "DAILY SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
