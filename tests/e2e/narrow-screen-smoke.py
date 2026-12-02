#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# P2 <360px 窄屏走查（fix/normans-v519）：320×720（iPhone SE 1 代）与 360×780（小安卓）两档，
# 遍历 首页/题库/单词/我的/模考入口/做题页(含解析)，320 额外跑 math-full 空卷交卷报告页。
# 主断言：documentElement 无页面级横向溢出（scrollWidth-innerWidth<=1）；溢出时收集越界元素辅助定位。
# 另断言底部 #tabbar 5 个按钮在窄屏均无遮挡可点。不进 CI，仅本地发版前验收资产。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

OVERFLOW_JS = """() => {
  const vw = window.innerWidth;
  const docOver = document.documentElement.scrollWidth - vw;
  const bad = [];
  if (docOver > 1) {
    document.querySelectorAll('body *').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' && r.width >= vw - 1) return; // 全屏 fixed 遮罩/容器
      if (r.right > vw + 1.5 || r.left < -1.5) {
        bad.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 46), id: el.id || '',
                   right: Math.round(r.right), left: Math.round(r.left), w: Math.round(r.width) });
      }
    });
  }
  return { docOver, bad: bad.slice(0, 8) };
}"""

TABBAR_HIT_JS = """() => {
  const tb = document.querySelector('#tabbar');
  if (!tb) return { ok: false, bad: ['no-tabbar'] };
  const bad = [];
  [...tb.querySelectorAll('.tab-item')].forEach(e => {
    const r = e.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) { bad.push(e.dataset.nav + ':zero'); return; }
    const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!e.contains(t)) bad.push(e.dataset.nav + ':covered');
  });
  return { ok: bad.length === 0, bad };
}"""

async def click_nav(pg, nav):
    # 移动底部栏 #tabbar 唯一可见；桌面侧栏 #sideNav 在窄屏零尺寸，裸 .tab-item 会误命中。
    # mock 不在底部 tabbar，走首页快捷区 .qi。
    sels = [f'#tabbar .tab-item[data-nav="{nav}"]', f'.qi[data-nav="{nav}"]', f'[data-nav="{nav}"]']
    for sel in sels:
        try:
            await pg.click(sel, timeout=3500)
            await pg.wait_for_timeout(520)
            return True
        except Exception:
            continue
    return False

async def check(pg, label, w, fails, shot_name):
    await pg.wait_for_timeout(280)
    r = await pg.evaluate(OVERFLOW_JS)
    ok = r["docOver"] <= 1
    log(ok, f"[{w}px] {label} 无页面级横向溢出（超出 {r['docOver']}px）")
    if not ok:
        fails.append(f"{w}:{label}")
        print("      越界元素:", r["bad"][:6])
    try:
        await pg.screenshot(path=os.path.join(SHOT, f"narrow-{w}-{shot_name}.png"), full_page=True)
    except Exception:
        pass

async def run_width(b, w, h, is320, fails):
    ctx = await b.new_context(viewport={"width": w, "height": h}, is_mobile=True, has_touch=True, device_scale_factor=2)
    pg = await ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
        timeout=60000)
    await pg.wait_for_timeout(450)

    await check(pg, "首页", w, fails, "home")
    hit = await pg.evaluate(TABBAR_HIT_JS)
    log(hit["ok"], f"[{w}px] 底部 tabbar 5 按钮均可见可点（{hit['bad'] if not hit['ok'] else 'home/bank/words/wrong/me'}）")
    if not hit["ok"]:
        fails.append(f"{w}:tabbar-hit")

    for nav, label, shot in [("bank", "题库", "bank"), ("words", "单词", "words"), ("me", "我的", "me")]:
        if not await click_nav(pg, nav):
            log(False, f"[{w}px] {label} 导航入口未找到")
            fails.append(f"{w}:{label}-nav")
            continue
        await check(pg, label, w, fails, shot)

    # 模考入口：回首页点快捷区 .qi[data-nav=mock]
    await click_nav(pg, "home")
    if await click_nav(pg, "mock"):
        await check(pg, "模考入口", w, fails, "mock")
    else:
        log(False, f"[{w}px] 模考入口未找到")
        fails.append(f"{w}:mock-nav")

    # 做题页（单题 fill）+ 提交后解析
    await pg.evaluate("() => window.__debug.startSession({ids:['mq4'], limit:1, title:'窄屏走查'})")
    await pg.wait_for_selector(".practice-wrap", timeout=15000)
    await pg.wait_for_timeout(450)
    await check(pg, "做题页", w, fails, "practice")
    try:
        await pg.fill("#fillInput", "2")
        await pg.wait_for_timeout(150)
        await pg.click('[data-act="submit"]', timeout=3000)
        await pg.wait_for_function("() => document.body.innerText.includes('评分要点')", timeout=8000)
        await pg.wait_for_timeout(400)
        await check(pg, "做题解析", w, fails, "practice-exp")
    except Exception as e:
        log(False, f"[{w}px] 做题提交/解析异常：{str(e)[:80]}")
        fails.append(f"{w}:practice-submit")

    # 320 最窄档：干净重载回首页，math-full 空卷交卷报告页（分数卡/答题卡是窄屏重灾区）
    if is320:
        try:
            await pg.goto(BASE, wait_until="domcontentloaded")
            await pg.wait_for_function(
                "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
                timeout=60000)
            await pg.wait_for_timeout(400)
            await pg.click('[data-act="exam"][data-plan="math-full"]', timeout=5000)
            await pg.wait_for_selector(".practice-wrap", timeout=25000)
            await pg.wait_for_timeout(600)
            await pg.click('[data-act="submit-exam"]', timeout=4000)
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
            await check(pg, "模考报告", w, fails, "exam-report")
        except Exception as e:
            log(False, f"[{w}px] 模考报告流程异常：{str(e)[:110]}")
            fails.append(f"{w}:exam-report")

    log(not errs, f"[{w}px] 无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs:
        fails.append(f"{w}:js")
    await ctx.close()

async def main():
    fails = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run_width(b, 320, 720, True, fails)
        await run_width(b, 360, 780, False, fails)
        await b.close()
    print("\n" + ("NARROW-SCREEN SMOKE PASSED" if not fails else "NARROW-SCREEN SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
