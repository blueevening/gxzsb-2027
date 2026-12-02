#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# english-full 空卷交卷冒烟（本地 wip）：验证组卷结构、交卷未答计数、报告 150 口径（客观/主观分离）。
import asyncio, os, sys
from playwright.async_api import async_playwright
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
SERIOUS = ("Uncaught", "TypeError", "ReferenceError", "SyntaxError", "is not a function", "Cannot read propert")
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def main():
    fails = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        ctx = await b.new_context(viewport={"width": 1280, "height": 900})
        pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append("PAGEERROR " + str(e)))
        pg.on("console", lambda m: errs.append("CONSOLE " + m.text) if m.type == "error" and any(k in m.text for k in SERIOUS) else None)
        await pg.goto(BASE, wait_until="domcontentloaded")
        await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
        await pg.wait_for_timeout(500)

        # 进入 english-full 组卷（首页按钮；若无则先点模考导航）
        btn = await pg.query_selector('[data-act="exam"][data-plan="english-full"]')
        if not btn:
            await pg.evaluate("""() => { const el=[...document.querySelectorAll('button,a,[data-nav],[data-act]')].find(e=>/模拟考试|模考/.test(e.textContent||'')); if(el) el.click(); }""")
            await pg.wait_for_timeout(900)
            btn = await pg.query_selector('[data-act="exam"][data-plan="english-full"]')
        if not btn:
            print("  FAIL 找不到 english-full 开始按钮"); sys.exit(1)
        await btn.click()
        await pg.wait_for_selector(".practice-wrap", timeout=25000)
        await pg.wait_for_timeout(700)

        info = await pg.evaluate("""() => {
            const s = window.__debug.state.session;
            if (!s || !s.exam) return { ok:false };
            const sec = {};
            s.q.forEach(q => { const lab = (s.exam.sectionOf[q.id]||{}).sectionLabel || q.type; sec[lab]=(sec[lab]||0)+1; });
            return { ok:true, n:s.q.length, plan:s.exam.planId, minutes:s.exam.plan.minutes, total:s.exam.plan.totalScore, sec };
        }""")
        print("  组卷:", info)
        expect_n = 20+5+5+8+1+1
        log(info.get("ok") and info.get("n") == expect_n, f"english-full 组卷 {expect_n} 道大题（实际 {info.get('n')}）")
        log(info.get("total") == 150 and info.get("minutes") == 120, "计划 120 分钟 / 150 分")
        sec = info.get("sec", {})
        log(sec.get("词汇与语法") == 20 and sec.get("阅读理解") == 5 and sec.get("填空") == 5
            and sec.get("英译汉选择") == 8 and sec.get("汉译英") == 1 and sec.get("应用文写作") == 1,
            "section 分布 20/5/5/8/1/1：" + str(sec))

        # 空卷直接交卷
        await pg.click('[data-act="submit-exam"]')
        await pg.wait_for_timeout(700)
        # 确认弹窗
        try:
            await pg.get_by_role("button", name="确认交卷").first.click(timeout=4000)
        except Exception:
            try:
                await pg.get_by_text("确认交卷", exact=False).first.click(timeout=3000)
            except Exception as e:
                print("  （无确认弹窗或已自动交卷）", str(e)[:80])
        await pg.wait_for_function("() => document.body.innerText.includes('客观题得分')", timeout=15000)
        await pg.wait_for_timeout(500)
        txt = await pg.inner_text("body")
        await pg.screenshot(path=os.path.join(SHOT, "exam-empty-report.png"), full_page=True)

        checks = [
            ("客观题得分 0 / 100", "客观题得分" in txt and "0 / 100" in txt),
            ("主观题待自评 50 分（10 题）", "主观题待自评：50 分（10 题）" in txt),
            ("试卷满分 150 分", "试卷满分 150 分" in txt),
            ("主观 section 待评 24/8/18", ("待评 24" in txt and "待评 8" in txt and "待评 18" in txt)),
            ("未答计数 30", "含未答 30" in txt),
        ]
        for name, ok in checks:
            log(ok, name)
            if not ok: fails.append(name)
        log(not errs, "桌面全程无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs: fails.append("JS " + "|".join(errs[:5]))
        await ctx.close()
        await b.close()

    print("\n" + ("EXAM EMPTY SMOKE PASSED" if not fails else "EXAM EMPTY SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
