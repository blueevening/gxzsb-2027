#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.2.7 答题卷进度条/题号导航优化回归（V5.2.8 增补文案去重与英语范文题口径）：
# 1) 考试开考初始进度 0%，作答单选后进度条增长、出现「已答 N/M · 第 X 题」、当前圆点 answered+now；
# 2) 桌面端右侧答题卡与顶部圆点双端均可见；
# 3) 移动端大题量（专业合卷 81 题组）点末尾题号后，顶部圆点自动横向滚动到当前题；
# 4) 英语卷范文题(translate/write)圆点 is-fanwen 虚线态、答题卡标题按可作答口径 0/30；
# 5) 无 JS 错误。外层展示改动，不碰会话/判分。
import asyncio, os, sys, json, re
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def click_visible(pg, sel):
    await pg.evaluate(f"""() => {{
      const els=[...document.querySelectorAll({json.dumps(sel)})];
      const v=els.find(e=>e.offsetParent!==null)||els[0];
      if(v) v.click();
    }}""")

async def goto_start(pg, plan):
    await pg.evaluate("()=>{location.hash='#/mock';}")
    await pg.wait_for_selector(".exam-card-v2", timeout=15000)
    await pg.wait_for_timeout(250)
    await click_visible(pg, f'[data-act="exam-start"][data-plan="{plan}"]')
    await pg.wait_for_selector(".exam-start-card", timeout=15000)
    await pg.wait_for_timeout(300)

async def start_exam(pg, plan, n):
    await goto_start(pg, plan)
    await click_visible(pg, f'[data-act="exam"][data-plan="{plan}"]')
    await pg.wait_for_selector(".practice-wrap", timeout=30000)
    await pg.wait_for_function(
        f"() => window.__debug.state.session && window.__debug.state.session.exam && window.__debug.state.session.q.length==={n}",
        timeout=20000)
    await pg.wait_for_timeout(400)

async def run(browser, vp, mobile, label, fails, errs):
    ctx = await browser.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile,
                                     device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{label}] {e}"))
    try:
        await pg.goto(BASE, wait_until="domcontentloaded", timeout=45000)
        await pg.wait_for_function(
            "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
            timeout=60000)
        await pg.wait_for_timeout(400)

        await start_exam(pg, "math-full", 23)

        # 1) 初始进度 0%
        pct0 = await pg.text_content(".q-progress-pct")
        w0 = await pg.evaluate("() => document.querySelector('.q-progress > i').style.width")
        log(pct0 and pct0.strip() == "0%", f"[{label}] 开考初始进度 0%（实际 {pct0!r} width={w0}）")
        if not (pct0 and pct0.strip() == "0%"): fails.append(f"{label} 初始进度非0")

        # 2) 布局：顶部题号条双端均可见（既有 goto 导航依赖）；右侧答题卡仅桌面显示
        topDisp = await pg.evaluate("() => getComputedStyle(document.querySelector('.q-dots-top')).display")
        asideDisp = await pg.evaluate("() => getComputedStyle(document.querySelector('.answer-card-panel')).display")
        if mobile:
            log(topDisp != "none" and asideDisp == "none",
                f"[{label}] 移动端顶部圆点可见({topDisp})、右侧答题卡隐藏({asideDisp})")
            if not (topDisp != "none" and asideDisp == "none"): fails.append(f"{label} 移动布局错")
        else:
            log(topDisp != "none" and asideDisp != "none",
                f"[{label}] 桌面端顶部圆点({topDisp})与右侧答题卡({asideDisp})均可见")
            if not (topDisp != "none" and asideDisp != "none"): fails.append(f"{label} 桌面布局错")

        # 3) 作答第 1 题（数学单选），进度增长 + 已答文案 + 圆点 answered/now
        await click_visible(pg, ".practice-wrap .opt")
        try:
            await pg.wait_for_function(
                "() => { const e=document.querySelector('.q-progress-pct'); return e && e.textContent.trim()!=='0%'; }",
                timeout=10000)
        except Exception:
            pass
        pct1 = (await pg.text_content(".q-progress-pct") or "").strip()
        headText = await pg.text_content(".practice-head")
        nowCls = await pg.evaluate("""() => {
          const d=document.querySelector('.q-dots-top .q-dot.now') || document.querySelector('.answer-card-panel .q-dot.now');
          return d ? d.className : '';
        }""")
        log(pct1 not in ("", "0%"), f"[{label}] 作答后进度条增长（{pct1}）")
        if pct1 in ("", "0%"): fails.append(f"{label} 作答后进度未增长")
        log("已答 1/" in headText, f"[{label}] 顶部出现「已答 1/N」文案（{ '已答 1/' in headText }）")
        if "已答 1/" not in headText: fails.append(f"{label} 缺已答文案")
        # V5.2.8：考试信息行位置段改为「第 X 题」，不得再出现「已答 1/23 · 1/23」重复分母
        rowText = await pg.text_content(".practice-head .row-between .mono.muted") or ""
        rowNorm = re.sub(r"\s+", "", rowText)
        log("已答1/23·第1题" in rowNorm, f"[{label}] 信息行「已答 1/23 · 第 1 题」无重复分母（{rowText.strip()[:48]}）")
        if "已答1/23·第1题" not in rowNorm: fails.append(f"{label} 信息行文案错 {rowText.strip()[:60]}")
        if "1/23·1/23" in rowNorm: fails.append(f"{label} 信息行仍重复分母 {rowText.strip()[:60]}")
        # 数学卷无范文题，顶部不应出现 is-fanwen，答题卡图例也不应出现范文说明
        nFanwenTop = await pg.eval_on_selector_all(".q-dots-top .q-dot.is-fanwen", "els=>els.length")
        log(nFanwenTop == 0, f"[{label}] 数学卷顶部无范文题圆点（实际 {nFanwenTop}）")
        if nFanwenTop != 0: fails.append(f"{label} 数学卷误标范文点 {nFanwenTop}")
        asideLegend = await pg.text_content(".answer-card-panel p") or ""
        log("虚线=范文题" not in re.sub(r"\s+", "", asideLegend),
            f"[{label}] 数学卷答题卡图例不显示范文说明（{asideLegend.strip()[:40]}）")
        if "虚线=范文题" in re.sub(r"\s+", "", asideLegend): fails.append(f"{label} 数学卷图例冗余范文说明")
        log("answered" in nowCls and "now" in nowCls, f"[{label}] 当前圆点为 answered+now（{nowCls}）")
        if not ("answered" in nowCls and "now" in nowCls): fails.append(f"{label} 圆点态错 {nowCls}")

        await pg.wait_for_timeout(300)
        await pg.screenshot(path=os.path.join(SHOT, f"progress-{label}-answered.png"))

        # 4) 下一题：当前题号推进到 1
        await click_visible(pg, "[data-act=next]")
        await pg.wait_for_function("() => window.__debug.state.session.i===1", timeout=8000)
        curI = await pg.evaluate("() => window.__debug.state.session.i")
        log(curI == 1, f"[{label}] 下一题后 current i=1（实际 {curI}）")
        if curI != 1: fails.append(f"{label} 下一题失败")

        # 5) 移动端大题量圆点自动横滚（专业合卷 81 题组）
        if mobile:
            await pg.evaluate("()=>{location.hash='#/mock';}")
            await pg.wait_for_selector(".exam-card-v2", timeout=15000); await pg.wait_for_timeout(300)
            await start_exam(pg, "major-combined", 81)
            # 点最后一个顶部圆点
            await pg.evaluate("""() => {
              const dots=[...document.querySelectorAll('.q-dots-top .q-dot')];
              const last=dots[dots.length-1]; if(last) last.click();
            }""")
            await pg.wait_for_function("() => window.__debug.state.session.i===80", timeout=10000)
            await pg.wait_for_timeout(500)
            scroll = await pg.evaluate("""() => {
              const box=document.querySelector('.q-dots-top');
              const now=box.querySelector('.q-dot.now');
              const br=now.getBoundingClientRect(), cr=box.getBoundingClientRect();
              return { left: box.scrollLeft, visible: br.left>=cr.left-2 && br.right<=cr.right+2,
                       nowI: now.getAttribute('data-i') };
            }""")
            log(scroll["left"] > 0 and scroll["visible"] and scroll["nowI"] == "80",
                f"[{label}] 大题量点末尾题号后圆点自动横滚并可见（scrollLeft={scroll['left']:.0f}, visible={scroll['visible']}, i={scroll['nowI']}）")
            if not (scroll["left"] > 0 and scroll["visible"] and scroll["nowI"] == "80"):
                fails.append(f"{label} 圆点自动滚动失败 {scroll}")
            await pg.screenshot(path=os.path.join(SHOT, f"progress-{label}-major-scroll.png"))

    except Exception as e:
        fails.append(f"{label} EXC {e!r}"); print(f"  FAIL [{label}] {e!r}")
        try: await pg.screenshot(path=os.path.join(SHOT, f"progress-{label}-error.png"))
        except Exception: pass
    finally:
        await ctx.close()

async def run_english_fanwen(browser, fails, errs):
    """V5.2.8：英语卷 40 题=30 可作答 + 10 范文(translate/write)；答题卡标题按 30 口径，范文点虚线态。"""
    label = "english-fanwen"
    ctx = await browser.new_context(viewport={"width":1280,"height":900}, device_scale_factor=1)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{label}] {e}"))
    try:
        await pg.goto(BASE, wait_until="domcontentloaded", timeout=45000)
        await pg.wait_for_function(
            "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
            timeout=60000)
        await pg.wait_for_timeout(400)
        await start_exam(pg, "english-full", 40)

        title0 = (await pg.text_content(".answer-card-panel .mono") or "").strip()
        log(title0 == "0/30", f"[{label}] 答题卡标题按可作答口径 0/30（实际 {title0!r}）")
        if title0 != "0/30": fails.append(f"{label} 标题口径错 {title0}")

        nTop = await pg.eval_on_selector_all(".q-dots-top .q-dot.is-fanwen", "els=>els.length")
        nAside = await pg.eval_on_selector_all(".answer-card-panel .q-dot.is-fanwen", "els=>els.length")
        log(nTop == 10 and nAside == 10, f"[{label}] 顶部/答题卡范文圆点各 10 个（top={nTop}, aside={nAside}）")
        if not (nTop == 10 and nAside == 10): fails.append(f"{label} 范文点数错 top={nTop} aside={nAside}")

        tip = await pg.eval_on_selector(".answer-card-panel .q-dot.is-fanwen", "el=>el.getAttribute('title')||''")
        log("范文学习题" in tip and "不计入" in tip, f"[{label}] 范文点 title 标注不计入进度（{tip[:40]}）")
        if "范文学习题" not in tip: fails.append(f"{label} 范文 title 缺标注")

        legend = await pg.text_content(".answer-card-panel p") or ""
        log("虚线=范文题" in re.sub(r"\s+", "", legend), f"[{label}] 答题卡图例含范文题说明（{legend.strip()[-46:]}）")
        if "虚线=范文题" not in re.sub(r"\s+", "", legend): fails.append(f"{label} 图例缺范文说明")

        # 跳到第一道客观题作答，标题应 1/30，范文点不被标 answered
        idx = await pg.evaluate("""() => {
          const qs=window.__debug.state.session.q;
          const i=qs.findIndex(q=>q.type==='single'||q.type==='judge');
          return i;
        }""")
        if idx is not None and idx >= 0:
            await pg.evaluate(f"()=>document.querySelector('.q-dots-top .q-dot[data-i=\"{idx}\"]').click()")
            await pg.wait_for_function(f"()=>window.__debug.state.session.i==={idx}", timeout=8000)
            await pg.wait_for_timeout(300)
            await click_visible(pg, ".practice-wrap .opt")
            try:
                await pg.wait_for_function(
                    "() => { const e=document.querySelector('.answer-card-panel .mono'); return e && e.textContent.trim()==='1/30'; }",
                    timeout=10000)
                grew = True
            except Exception:
                grew = False
            title1 = (await pg.text_content(".answer-card-panel .mono") or "").strip()
            log(grew and title1 == "1/30", f"[{label}] 作答客观题后答题卡 1/30（实际 {title1!r}）")
            if not (grew and title1 == "1/30"): fails.append(f"{label} 作答后标题未到1/30 {title1}")
            nFanwenAnswered = await pg.eval_on_selector_all(
                ".answer-card-panel .q-dot.is-fanwen.answered", "els=>els.length")
            log(nFanwenAnswered == 0, f"[{label}] 范文点不被标记为已作答（{nFanwenAnswered}）")
            if nFanwenAnswered != 0: fails.append(f"{label} 范文点误标 answered")
        await pg.screenshot(path=os.path.join(SHOT, "progress-english-fanwen.png"))
    except Exception as e:
        fails.append(f"{label} EXC {e!r}"); print(f"  FAIL [{label}] {e!r}")
        try: await pg.screenshot(path=os.path.join(SHOT, "progress-english-fanwen-error.png"))
        except Exception: pass
    finally:
        await ctx.close()

async def main():
    os.makedirs(SHOT, exist_ok=True)
    fails, errs = [], []
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run(browser, {"width":1280,"height":900}, False, "desktop", fails, errs)
        await run(browser, {"width":390,"height":844}, True, "mobile", fails, errs)
        await run_english_fanwen(browser, fails, errs)
        await browser.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append("JS")
    print("\n" + ("EXAM-PROGRESS SMOKE PASSED" if not fails else "EXAM-PROGRESS SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
