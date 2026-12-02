#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.3.2 公式速查 ↔ 题库关联 冒烟：
# 桌面1280 + 移动390 + 深色；断言公式卡片/关联徽章/引擎缓存、展开预览、单题跳转、
# 精准组卷、无关联兜底不跳空页、只看有题、五科切换、无横向溢出、无 pageerror；截图供目检。
import asyncio, os, sys, time
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
fails = []

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

def check(cond, m):
    log(cond, m)
    if not cond:
        fails.append(m)

async def open_formula(pg):
    url = BASE.split("#")[0] + "?cb=" + str(int(time.time() * 1000)) + "#/formula"
    await pg.goto(url, wait_until="domcontentloaded", timeout=60000)
    await pg.wait_for_function(
        "()=>window.STUDY_DATA&&window.STUDY_DATA.questions&&window.STUDY_DATA.questions.length>=2400",
        timeout=60000)
    await pg.wait_for_selector(".formula-page .f-item", timeout=30000)
    await pg.wait_for_timeout(400)

async def session_state(pg):
    return await pg.evaluate(
        "()=>{const s=window.__debug.state;return {route:s.route,n:s.session?s.session.q.length:0,title:s.session?s.session.title:''};}")

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(
            executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])

        # ---------- 桌面 ----------
        ctx = await b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
        pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await open_formula(pg)

        stat = await pg.evaluate("""()=>({
          items:document.querySelectorAll('#fList .f-item').length,
          on:document.querySelectorAll('.f-link-badge.is-on').length,
          off:document.querySelectorAll('.f-link-badge.is-off').length,
          overflow:document.documentElement.scrollWidth-window.innerWidth
        })""")
        check(stat["items"] >= 40, f"桌面公式卡片渲染 {stat['items']} 张")
        check(stat["on"] >= 30, f"精准关联徽章 {stat['on']} 个")
        check(stat["overflow"] <= 1, f"桌面无横向溢出（{stat['overflow']}px）")

        cache = await pg.evaluate("()=>{const c=window.__debug.formulaLinks();return {size:c.size};}")
        check(cache["size"] >= 150, f"关联引擎缓存 {cache['size']} 条公式")

        # 展开预览
        await pg.locator(".f-link-badge.is-on").first.click()
        await pg.wait_for_timeout(250)
        prev = await pg.evaluate("""()=>{
          const card=document.querySelector('.f-link-badge.is-on').closest('.f-card');
          const pv=card.querySelector('.f-link-preview');
          return {hidden:pv.classList.contains('hidden'), minis:card.querySelectorAll('.f-q-mini').length};
        }""")
        check((not prev["hidden"]) and prev["minis"] >= 1, f"展开关联题目预览 {prev}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-desktop-preview.png"))

        # 预览单题跳转
        await pg.locator(".f-q-mini").first.click()
        await pg.wait_for_timeout(700)
        j = await session_state(pg)
        check(j["route"] == "practice" and j["n"] == 1 and "公式关联题" in j["title"], f"预览单题跳转 {j}")

        # 精准组卷
        await open_formula(pg)
        await pg.locator(".f-item .f-link-badge.is-on").first.evaluate(
            "el=>el.closest('.f-card').querySelector('button[data-act=formula-practice]').click()")
        await pg.wait_for_timeout(800)
        p5 = await session_state(pg)
        check(p5["route"] == "practice" and p5["n"] > 0 and "公式专练" in p5["title"], f"精准组卷跳转 {p5}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-desktop-practice.png"))

        # 无关联兜底（绝不跳空页）
        await open_formula(pg)
        off_count = await pg.locator(".f-link-badge.is-off").count()
        if off_count > 0:
            await pg.locator(".f-link-badge.is-off").first.evaluate(
                "el=>el.closest('.f-card').querySelector('button[data-act=formula-practice]').click()")
            await pg.wait_for_timeout(800)
            p6 = await session_state(pg)
            check(p6["route"] == "practice" and p6["n"] > 0, f"无精准关联走兜底组卷不跳空页 {p6}")
        else:
            log(True, "当前无 off 卡片（全部有关联），跳过兜底断言")

        # 只看有题
        await open_formula(pg)
        await pg.click(".f-only-chip")
        await pg.wait_for_timeout(250)
        only = await pg.evaluate("""()=>{
          const vis=[...document.querySelectorAll('#fList .f-item')].filter(c=>c.style.display!=='none');
          const bad=vis.filter(c=>{const r=c.querySelector('.f-link-row');return !r||r.getAttribute('data-has-link')!=='1';});
          return {visible:vis.length, bad:bad.length, active:document.querySelector('.f-only-chip').classList.contains('is-active')};
        }""")
        check(only["visible"] > 0 and only["bad"] == 0 and only["active"], f"只看有题过滤 {only}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-desktop-only.png"))
        await pg.click(".f-only-chip")

        # 五科切换
        for seg, sub in [("public", "高等数学"), ("public", "英语"),
                         ("major", "电工电子技术基础"), ("major", "C语言程序设计"),
                         ("major", "计算机网络基础")]:
            await open_formula(pg)
            await pg.click(f'button[data-act="fgroup"][data-v="{seg}"]')
            await pg.wait_for_timeout(250)
            await pg.click(f'button[data-act="ftab"][data-v="{sub}"]')
            await pg.wait_for_timeout(500)
            s = await pg.evaluate("""()=>({
              items:document.querySelectorAll('#fList .f-item').length,
              on:document.querySelectorAll('.f-link-badge.is-on').length
            })""")
            check(s["items"] >= 20 and s["on"] >= 20, f"{sub} 公式 {s['items']} 张 / 关联 {s['on']} 个")

        check(not errs, f"桌面无 pageerror（{errs[:2]}）")
        await ctx.close()

        # ---------- 移动 390 ----------
        ctx = await b.new_context(viewport={"width": 390, "height": 844},
                                  is_mobile=True, has_touch=True, device_scale_factor=2)
        pg = await ctx.new_page()
        merrs = []
        pg.on("pageerror", lambda e: merrs.append(str(e)))
        await open_formula(pg)
        m = await pg.evaluate("""()=>({
          items:document.querySelectorAll('#fList .f-item').length,
          on:document.querySelectorAll('.f-link-badge.is-on').length,
          overflow:document.documentElement.scrollWidth-window.innerWidth
        })""")
        check(m["items"] >= 40 and m["on"] >= 30 and m["overflow"] <= 1, f"移动390渲染无溢出 {m}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-mobile.png"))
        if m["on"] > 0:
            await pg.locator(".f-link-badge.is-on").first.click()
            await pg.wait_for_timeout(250)
            await pg.screenshot(path=os.path.join(SHOT, "formula-mobile-preview.png"))
        check(not merrs, f"移动无 pageerror（{merrs[:2]}）")
        await ctx.close()

        # ---------- 深色 ----------
        ctx = await b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
        pg = await ctx.new_page()
        await open_formula(pg)
        await pg.evaluate("()=>document.documentElement.setAttribute('data-theme','dark')")
        await pg.wait_for_timeout(300)
        d = await pg.evaluate("""()=>{
          const c=document.querySelector('.f-card');
          const m=getComputedStyle(c).backgroundColor.match(/\\d+/g);
          return {theme:document.documentElement.getAttribute('data-theme'), cardBg:getComputedStyle(c).backgroundColor,
            dark:m&&+m[0]===30&&+m[1]===30&&+m[2]===30};
        }""")
        check(d["theme"] == "dark" and d["dark"], f"深色公式卡片为 #1e1e1e（{d['cardBg']}）")
        await pg.screenshot(path=os.path.join(SHOT, "formula-dark.png"))
        await ctx.close()

        await b.close()

    print("\n==== formula-links-smoke RESULT ====")
    if fails:
        print("FAIL:", fails)
        sys.exit(1)
    print("FORMULA LINKS SMOKE PASSED")

asyncio.run(main())
