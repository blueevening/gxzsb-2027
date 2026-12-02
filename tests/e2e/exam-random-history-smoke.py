#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.2.0 模考「随机组卷 + 历史答卷保留」端到端冒烟（fix/v520-exam-path）
# 覆盖：
#  A 每次新开考随机抽题：两个独立会话开同一套 math-full，题集不完全相同（跨天/重开换题，pickBalanced 随机洗牌）；
#  B 交卷后历史答卷保留：空卷交卷 → 回模考列表出现「历史」→ 刷新页面后仍在（localStorage gxzsb.his3）
#    → 历史列表 .hist-card 有记录 → 点「查看解析」进入回看 .practice-wrap；桌面+移动双端。
import asyncio, os, sys, json
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _exam_nav import start_exam

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def click_visible(pg, sel):
    await pg.evaluate(f"""() => {{
      const els=[...document.querySelectorAll({json.dumps(sel)})];
      const v=els.find(e=>e.offsetParent!==null)||els[0];
      if(v) v.click();
    }}""")

async def open_and_ids(browser, vp, mobile, plan_id):
    ctx = await browser.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile,
                                    device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
        timeout=60000)
    await pg.wait_for_timeout(800)
    await start_exam(pg, plan_id)
    ids = await pg.evaluate("() => window.__debug.state.session.q.map(q => q.id)")
    await ctx.close()
    return ids

async def run(browser, vp, mobile, label, do_random, fails, errs):
    # ---------- A 随机组卷（仅桌面，纯 JS 逻辑与视口无关） ----------
    if do_random:
        ids1 = await open_and_ids(browser, vp, mobile, "math-full")
        ids2 = await open_and_ids(browser, vp, mobile, "math-full")
        s1, s2 = set(ids1), set(ids2)
        inter = len(s1 & s2)
        log(len(ids1) == 23 and len(ids2) == 23, f"[{label}] 两次开考均为 math-full 23 题（{len(ids1)}/{len(ids2)}）")
        if not (len(ids1) == 23 and len(ids2) == 23):
            fails.append(f"{label} 随机组卷题量异常")
        log(s1 != s2 and inter < 12, f"[{label}] 两次组卷题目不同（交集 {inter}/23，跨天重开换题）")
        if not (s1 != s2 and inter < 12):
            fails.append(f"{label} 组卷未随机换题 inter={inter}")

    # ---------- A2 全真卷 full-combined 端到端组卷：144 题/五段/专业三科均匀/600 分/540 分钟 ----------
    if do_random:
        ctxF = await browser.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile,
                                         device_scale_factor=2 if mobile else 1)
        pgF = await ctxF.new_page()
        await pgF.goto(BASE, wait_until="domcontentloaded")
        await pgF.wait_for_function(
            "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
            timeout=60000)
        await pgF.wait_for_timeout(800)
        # 先到考前确认页，校验考纲作答口径 164 题（英语阅读按子题展开），再正式开考
        await pgF.evaluate("() => { location.hash = '#/mock'; }")
        await pgF.wait_for_selector(".exam-card-v2", timeout=15000)
        await pgF.wait_for_timeout(200)
        await click_visible(pgF, '[data-act="exam-start"][data-plan="full-combined"]')
        await pgF.wait_for_selector(".exam-start-card", timeout=15000)
        await pgF.wait_for_timeout(300)
        startText = await pgF.evaluate("() => document.querySelector('.exam-start-card').innerText")
        log("164 题" in startText and "三科均分" in startText,
            f"[{label}] 全真考前页显示考纲口径 164 题 + 专业三科均分标注")
        if not ("164 题" in startText and "三科均分" in startText):
            fails.append(f"{label} 全真考前页题量/均分标注异常")
        await start_exam(pgF, "full-combined")
        full = await pgF.evaluate("""() => {
            const s = window.__debug.state.session;
            const qs = s.q || [];
            const bySubj = {};
            let score = 0;
            qs.forEach(q => {
              const subj = q.subject || 'math';
              bySubj[subj] = (bySubj[subj] || 0) + 1;
              score += (s.exam.scoreOf && s.exam.scoreOf[q.id]) || 0;
            });
            const secKeys = {};
            qs.forEach(q => {
              const k = (s.exam.sectionOf && s.exam.sectionOf[q.id] && s.exam.sectionOf[q.id].sectionKey) || '?';
              secKeys[k] = (secKeys[k] || 0) + 1;
            });
            return { n: qs.length, score, minutes: s.exam && s.exam.plan && s.exam.plan.minutes,
                     end: s.end, bySubj, secKeys, planId: s.exam && s.exam.planId };
        }""")
        log(full["planId"] == "full-combined" and full["n"] == 144 and abs(full["score"] - 600) < 0.01,
            f"[{label}] 全真卷组卷 144 题/600 分（实际 {full['n']} 题/{full['score']} 分）")
        if not (full["planId"] == "full-combined" and full["n"] == 144 and abs(full["score"] - 600) < 0.01):
            fails.append(f"{label} 全真卷题量/分值异常 {full['n']}/{full['score']}")
        log(full["minutes"] == 540, f"[{label}] 全真卷标准时长 540 分钟（实际 {full['minutes']}）")
        if full["minutes"] != 540:
            fails.append(f"{label} 全真卷时长非540: {full['minutes']}")
        # 专业三科（电工/C/计网）各 27 题
        majorOk = all((full["bySubj"].get(k) or 0) == 27 for k in ["电工电子技术基础", "C语言程序设计", "计算机网络基础"])
        log(majorOk, f"[{label}] 全真卷专业三科均匀各27题（{full['bySubj']}）")
        if not majorOk:
            fails.append(f"{label} 全真卷专业三科不均 {full['bySubj']}")
        await ctxF.close()

    # ---------- B 历史答卷保留闭环（双端） ----------
    ctx = await browser.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile,
                                    device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{label}] {e}"))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
        timeout=60000)
    await pg.wait_for_timeout(800)

    await start_exam(pg, "english-full")
    # 空卷直接交卷 + 确认弹窗
    await click_visible(pg, "[data-act=submit-exam]")
    await pg.wait_for_timeout(700)
    try:
        await pg.get_by_role("button", name="确认交卷").first.click(timeout=4000)
    except Exception:
        try:
            await pg.get_by_text("确认交卷", exact=False).first.click(timeout=3000)
        except Exception:
            pass
    await pg.wait_for_function("() => document.body.innerText.includes('客观题得分')", timeout=15000)
    await pg.wait_for_timeout(500)

    # 回模考列表，历史按钮出现
    await pg.evaluate("() => { location.hash = '#/mock'; }")
    await pg.wait_for_selector(".exam-card-v2", timeout=15000)
    await pg.wait_for_timeout(400)
    hasHistBtn = await pg.evaluate(
        "() => !!document.querySelector('[data-act=exam-history][data-plan=english-full]')")
    log(hasHistBtn, f"[{label}] 交卷后模考列表出现「历史」入口")
    if not hasHistBtn:
        fails.append(f"{label} 缺历史入口")

    # 刷新页面，历史从 localStorage 恢复（保留答卷记录）
    await pg.reload(wait_until="domcontentloaded")
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
        timeout=60000)
    await pg.wait_for_selector(".exam-card-v2", timeout=15000)
    await pg.wait_for_timeout(400)
    hasHistAfterReload = await pg.evaluate(
        "() => !!document.querySelector('[data-act=exam-history][data-plan=english-full]')")
    log(hasHistAfterReload, f"[{label}] 刷新后历史入口仍在（答卷持久化）")
    if not hasHistAfterReload:
        fails.append(f"{label} 刷新后历史丢失")

    lsHas = await pg.evaluate(
        "() => { try { return JSON.parse(localStorage.getItem('gxzsb.his3')||'[]').some(h => h.exam && h.exam.planId==='english-full'); } catch(e){ return false; } }")
    log(lsHas, f"[{label}] gxzsb.his3 含 english-full 答卷记录")
    if not lsHas:
        fails.append(f"{label} localStorage 无历史记录")

    # 进历史列表
    await click_visible(pg, '[data-act="exam-history"][data-plan="english-full"]')
    await pg.wait_for_selector(".hist-card", timeout=10000)
    await pg.wait_for_timeout(300)
    histCount = await pg.evaluate("() => document.querySelectorAll('.hist-card').length")
    log(histCount >= 1, f"[{label}] 历史列表渲染 {histCount} 条作答记录")
    if histCount < 1:
        fails.append(f"{label} 历史列表无记录")

    # 点查看解析进入回看
    await click_visible(pg, "[data-act=view-history]")
    await pg.wait_for_selector(".practice-wrap", timeout=10000)
    await pg.wait_for_timeout(500)
    review = await pg.evaluate(
        "() => { const s = window.__debug.state.session; return { route: window.__debug.state.route, review: !!(s && s.reviewMode), submitted: !!(s && s.examSubmitted) }; }")
    log(review["route"] == "practice" and review["review"] and review["submitted"],
        f"[{label}] 「查看解析」进入历史回看（route={review['route']}, review={review['review']}, submitted={review['submitted']}）")
    if not (review["route"] == "practice" and review["review"] and review["submitted"]):
        fails.append(f"{label} 历史回看异常 {review}")

    await ctx.close()

async def main():
    fails, errs = [], []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
                                    args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run(b, {"width": 1280, "height": 900}, False, "desktop", True, fails, errs)
        await run(b, {"width": 390, "height": 844}, True, "mobile", False, fails, errs)
        await b.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs:
        fails.append("JS")
    print("\n" + ("EXAM-RANDOM-HISTORY SMOKE PASSED" if not fails else "EXAM-RANDOM-HISTORY SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
