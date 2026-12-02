#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.2.0 模考路径优化端到端冒烟（分支 fix/v520-exam-path）
# 覆盖：
#  A 首页删除内嵌「考纲套卷」区块（无 data-act=exam、无该标题），六宫格「模拟考」入口保留；
#  B 独立模拟考列表：3 个分组 / 8 张卷卡 / 真实题量时长分值 / 无旧硬编码「50 道」；
#  C 考前确认页：卷结构段 + 时长三档（标准/紧凑/不限时）持久化，紧凑档开考 end-start≈0.75×标准；
#  D 暂停真冻结：pause-exam 写 pausedRemainMs 且 end=null，列表出现「继续考试」，resume 后 end 重新起算；
#  E 桌面 1280 / 移动 390 双端零横向溢出、无 pageerror。
import asyncio, os, sys, json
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
    await pg.wait_for_timeout(1000)

    # ---------- A 首页：删除考纲套卷区块，保留模拟考入口 ----------
    home = await pg.evaluate("""() => ({
      hasMockNav: !!document.querySelector('[data-nav=mock]'),
      hasExamAct: document.querySelectorAll('[data-act=exam]').length,
      hasKaoGangSection: document.body.innerText.includes('考纲套卷')
    })""")
    log(home["hasMockNav"], f"[{label}] 首页保留六宫格「模拟考」入口")
    if not home["hasMockNav"]:
        fails.append(f"{label} 缺模拟考入口")
    log(home["hasExamAct"] == 0, f"[{label}] 首页无内嵌直接开考按钮 data-act=exam（实际 {home['hasExamAct']}）")
    if home["hasExamAct"] != 0:
        fails.append(f"{label} 首页残留 exam 按钮")
    log(not home["hasKaoGangSection"], f"[{label}] 首页已删除「考纲套卷」区块文案")
    if home["hasKaoGangSection"]:
        fails.append(f"{label} 首页残留考纲套卷")
    ov = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    log(ov <= 1, f"[{label}] 首页无横向溢出（{ov}px）")
    if ov > 1:
        fails.append(f"{label} 首页溢出 {ov}px")

    # ---------- B 模拟考独立列表 ----------
    await click_visible(pg, "[data-nav=mock]")
    await pg.wait_for_selector(".exam-group-title", timeout=15000)
    await pg.wait_for_timeout(400)
    mock = await pg.evaluate("""() => ({
      n: document.querySelectorAll('.exam-card-v2').length,
      titles: [...document.querySelectorAll('.exam-group-title')].map(e => e.textContent.trim()),
      txt: document.body.innerText
    })""")
    log(mock["n"] == 8, f"[{label}] 模考列表 8 张卷卡（实际 {mock['n']}）")
    if mock["n"] != 8:
        fails.append(f"{label} 卷卡数 {mock['n']}")
    for g in ["公共基础课", "专业基础课", "综合模拟"]:
        log(g in mock["titles"], f"[{label}] 分组标题含「{g}」")
        if g not in mock["titles"]:
            fails.append(f"{label} 缺分组 {g}")
    for needle in ["23 题", "120 分钟", "150 分", "27 题", "60 分钟", "100 分",
                   "240 分钟", "300 分", "540 分钟", "600 分", "164 题"]:
        log(needle in mock["txt"], f"[{label}] 列表卡片含真实信息「{needle}」")
        if needle not in mock["txt"]:
            fails.append(f"{label} 列表缺 {needle}")
    log("50 道" not in mock["txt"], f"[{label}] 列表无旧硬编码「50 道」文案")
    if "50 道" in mock["txt"]:
        fails.append(f"{label} 残留 50 道文案")

    # ---------- C 考前确认页 + 紧凑档 ----------
    await click_visible(pg, '[data-act="exam-start"][data-plan="math-full"]')
    await pg.wait_for_selector(".exam-start-card", timeout=15000)
    await pg.wait_for_timeout(300)
    start = await pg.evaluate("""() => ({
      secs: document.querySelectorAll('.exam-start-sec').length,
      chips: [...document.querySelectorAll('[data-act=exam-duration]')].map(b => b.getAttribute('data-min')),
      active: (document.querySelector('[data-act=exam-duration].is-active') || {}).getAttribute
        ? document.querySelector('[data-act=exam-duration].is-active').getAttribute('data-min') : null
    })""")
    log(start["secs"] == 4, f"[{label}] 高数考前页 4 个题型结构段（实际 {start['secs']}）")
    if start["secs"] != 4:
        fails.append(f"{label} 考前结构段 {start['secs']}")
    log(start["chips"] == ["std", "compact", "free"], f"[{label}] 时长三档 标准/紧凑/不限时（{start['chips']}）")
    if start["chips"] != ["std", "compact", "free"]:
        fails.append(f"{label} 时长档位 {start['chips']}")
    log(start["active"] == "std", f"[{label}] 默认标准档（实际 {start['active']}）")
    if start["active"] != "std":
        fails.append(f"{label} 默认档位 {start['active']}")

    await click_visible(pg, '[data-act="exam-duration"][data-min="compact"]')
    await pg.wait_for_timeout(300)
    dur = await pg.evaluate("""() => {
      const active = document.querySelector('[data-act=exam-duration].is-active');
      let stored = null;
      try { stored = JSON.parse(localStorage.getItem('gxzsb.examDur') || '{}'); } catch (e) {}
      return { active: active ? active.getAttribute('data-min') : null, stored: stored && stored['math-full'] };
    }""")
    log(dur["active"] == "compact" and dur["stored"] == "compact",
        f"[{label}] 切紧凑档并持久化（active={dur['active']}, stored={dur['stored']}）")
    if not (dur["active"] == "compact" and dur["stored"] == "compact"):
        fails.append(f"{label} 紧凑档切换/持久化失败")

    ov2 = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    log(ov2 <= 1, f"[{label}] 考前页无横向溢出（{ov2}px）")
    if ov2 > 1:
        fails.append(f"{label} 考前页溢出 {ov2}px")

    await click_visible(pg, '[data-act="exam"][data-plan="math-full"]')
    await pg.wait_for_selector(".practice-wrap", timeout=30000)
    await pg.wait_for_function(
        "() => window.__debug.state.session && window.__debug.state.session.exam && window.__debug.state.session.q.length>0",
        timeout=20000)
    await pg.wait_for_timeout(400)
    sess = await pg.evaluate("""() => {
      const s = window.__debug.state.session;
      return { plan: s.exam.planId, n: s.q.length, start: s.start, end: s.end,
               remain: s.end ? s.end - s.start : null };
    }""")
    log(sess["plan"] == "math-full" and sess["n"] == 23,
        f"[{label}] 紧凑档开考 math-full 23 题（plan={sess['plan']}, n={sess['n']}）")
    if not (sess["plan"] == "math-full" and sess["n"] == 23):
        fails.append(f"{label} 开考组卷异常 {sess}")
    log(sess["remain"] is not None and abs(sess["remain"] - 90 * 60000) < 2000,
        f"[{label}] 紧凑档时长≈90 分钟（实际 {round((sess['remain'] or 0) / 60000, 2)} 分）")
    if not (sess["remain"] is not None and abs(sess["remain"] - 90 * 60000) < 2000):
        fails.append(f"{label} 紧凑时长错误 {sess['remain']}")

    # ---------- D 暂停真冻结 + 继续闭环 ----------
    await click_visible(pg, "[data-act=pause-exam]")
    await pg.wait_for_selector(".exam-card-v2", timeout=10000)
    await pg.wait_for_timeout(400)
    paused = await pg.evaluate("""() => {
      let d = null;
      try { d = JSON.parse(localStorage.getItem('gxzsb.session') || 'null'); } catch (e) {}
      return {
        end: d ? d.end : null,
        pausedRemain: d ? d.pausedRemainMs : null,
        resumeBtn: !!document.querySelector('[data-act=exam-resume][data-plan=math-full]'),
        route: window.__debug.state.route
      };
    }""")
    log(paused["route"] == "mock", f"[{label}] 暂停后回到模考列表（route={paused['route']}）")
    if paused["route"] != "mock":
        fails.append(f"{label} 暂停未回列表 {paused['route']}")
    log(paused["end"] is None and paused["pausedRemain"] is not None and paused["pausedRemain"] > 0,
        f"[{label}] 暂停真正冻结：end=null、pausedRemainMs={paused['pausedRemain']}")
    if not (paused["end"] is None and paused["pausedRemain"] and paused["pausedRemain"] > 0):
        fails.append(f"{label} 暂停冻结失败 {paused}")
    log(paused["resumeBtn"], f"[{label}] 列表出现「继续考试」入口")
    if not paused["resumeBtn"]:
        fails.append(f"{label} 缺继续考试入口")

    await click_visible(pg, '[data-act="exam-resume"][data-plan="math-full"]')
    await pg.wait_for_selector(".practice-wrap", timeout=10000)
    await pg.wait_for_timeout(500)
    resumed = await pg.evaluate("""() => {
      const s = window.__debug.state.session;
      return { route: window.__debug.state.route, end: s.end, paused: s.pausedRemainMs,
               remain: s.end ? s.end - Date.now() : null };
    }""")
    log(resumed["route"] == "practice" and resumed["end"] is not None and resumed["paused"] is None,
        f"[{label}] 继续后回到考试、end 重新起算、pausedRemainMs 已清（route={resumed['route']}, end={resumed['end']}, paused={resumed['paused']}）")
    if not (resumed["route"] == "practice" and resumed["end"] is not None and resumed["paused"] is None):
        fails.append(f"{label} 继续恢复异常 {resumed}")
    log(resumed["remain"] is not None and resumed["remain"] > 0 and resumed["remain"] <= 90 * 60000 + 2000,
        f"[{label}] 继续后剩余时间有效（{round((resumed['remain'] or 0) / 60000, 2)} 分）")
    if not (resumed["remain"] is not None and resumed["remain"] > 0):
        fails.append(f"{label} 继续后剩余时间无效")

    ov3 = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    log(ov3 <= 1, f"[{label}] 模考列表/考试页无横向溢出（{ov3}px）")
    if ov3 > 1:
        fails.append(f"{label} 暂停后溢出 {ov3}px")

    await ctx.close()

async def main():
    fails, errs = [], []
    os.makedirs(SHOT, exist_ok=True)
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run(browser, {"width": 1280, "height": 900}, False, "desktop", fails, errs)
        await run(browser, {"width": 390, "height": 844}, True, "mobile", fails, errs)
        await browser.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs:
        fails.append("JS")
    print("\n" + ("EXAM-PATH SMOKE PASSED" if not fails else "EXAM-PATH SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
