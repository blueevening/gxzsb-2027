#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #25 离线 SW 冒烟（本地 wip）：
# 1) 在线打开，SW 注册激活并 install 预缓存核心文件（gxzsb-static-*，≥18）；
# 2) set_offline(True) 后在原页验证离线模拟生效（navigator.onLine=false、未缓存请求失败）；
# 3) 离线状态新开页面 goto：SW 导航回退 index.html + 静态缓存命中，题库 2391 可用并进入英语练习；
# 4) 恢复联网。截图存 tests/e2e/screenshots。
import asyncio, os, sys
from playwright.async_api import async_playwright
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def main():
    fails=[]
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
        ctx = await b.new_context(viewport={"width":1280,"height":900})
        pg = await ctx.new_page()
        errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))

        # 1) 在线：SW 激活 + 预缓存
        await pg.goto(BASE, wait_until="domcontentloaded")
        await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
        await pg.wait_for_function("""async () => {
          if (!navigator.serviceWorker || !navigator.serviceWorker.controller) return false;
          const keys = await caches.keys();
          const st = keys.find(k => k.indexOf('gxzsb-static-') === 0);
          if (!st) return false;
          const reqs = await caches.open(st).then(c => c.keys());
          return reqs.length >= 18;
        }""", timeout=30000)
        cache_info = await pg.evaluate("""async () => {
          const keys = await caches.keys();
          const st = keys.find(k => k.indexOf('gxzsb-static-') === 0);
          const c = await caches.open(st);
          const reqs = await c.keys();
          const urls = reqs.map(r => new URL(r.url).pathname);
          const need = ['/math-bank.js','/english-bank.js','/app.js','/boot.js','/index.html','/all-bank.js'];
          const missing = need.filter(n => !urls.some(u => u === n || u.endsWith(n)));
          return {cache: st, count: reqs.length, missing};
        }""")
        print("  预缓存:", cache_info)
        log(cache_info["count"] >= 18 and not cache_info["missing"], "SW install 预缓存核心文件齐全（≥18，无缺失）")
        if cache_info["missing"]: fails.append("预缓存缺失:"+",".join(cache_info["missing"]))

        # 2) 离线模拟生效（原页，不 reload）
        await ctx.set_offline(True)
        await pg.wait_for_timeout(500)
        probe = await pg.evaluate("""async () => {
          let blocked = false;
          try { await fetch('/__offline_probe_' + Date.now() + '.js', {cache:'no-store'}); }
          catch (e) { blocked = true; }
          return {online: navigator.onLine, blocked};
        }""")
        print("  离线模拟探针:", probe)
        log(probe["online"] is False and probe["blocked"], "断网模拟生效（navigator.onLine=false，未缓存请求被阻断）")
        if not (probe["online"] is False and probe["blocked"]): fails.append("离线模拟未生效")

        # 3) 离线新开页面 goto（真实断网打开场景）
        pg2 = await ctx.new_page()
        errs2=[]; pg2.on("pageerror", lambda e: errs2.append(str(e)))
        try:
            await pg2.goto(BASE, wait_until="domcontentloaded", timeout=30000)
        except Exception as e:
            print("  离线 goto 异常:", str(e)[:160])
        await pg2.wait_for_timeout(3000)
        offline = await pg2.evaluate("""() => {
          const q = window.STUDY_DATA && window.STUDY_DATA.questions ? window.STUDY_DATA.questions.length : 0;
          return {online: navigator.onLine, q, hasApp: !!document.querySelector('#app')};
        }""")
        print("  离线新页:", offline)
        log(offline["q"] >= 2391 and offline["hasApp"], f"离线新页面从 SW 缓存加载题库（{offline['q']} 题，app 已渲染）")
        if not (offline["q"] >= 2391 and offline["hasApp"]): fails.append("离线新页题库不可用")

        # 离线进入英语练习（V5.3.26 起免登入口为登录页的 [data-act="guest"]，旧 boot-guest 兼容保留）
        try:
            guest = pg2.locator('[data-act="boot-guest"], [data-act="guest"]')
            if await guest.count():
                await guest.first.click(timeout=3000); await pg2.wait_for_timeout(1200)
        except Exception: pass
        await pg2.evaluate("()=>{ if(window.__debug&&window.__debug.state) window.__debug.state.practiceMode='test'; }")
        await pg2.evaluate("""() => { try { if (window.__debug && window.__debug.startSession) window.__debug.startSession({subject:'英语', mode:'practice', onlyWrong:false, dueOnly:false}); } catch(e){} }""")
        await pg2.wait_for_timeout(1300)
        practice = await pg2.evaluate("()=>({wrap:!!document.querySelector('.practice-wrap'), q: window.__debug&&window.__debug.state&&window.__debug.state.session?window.__debug.state.session.q.length:0})")
        print("  离线进入练习:", practice)
        log(practice["wrap"] and practice["q"] > 0, "离线可进入英语刷题会话")
        if not (practice["wrap"] and practice["q"] > 0): fails.append("离线练习失败")
        await pg2.screenshot(path=os.path.join(SHOT,"offline-practice.png"))

        await ctx.set_offline(False)
        log(not errs and not errs2, "无严重 JS 错误" + (f"：{errs[:2]}{errs2[:2]}" if (errs or errs2) else ""))
        if errs or errs2: fails.append("JS")
        await ctx.close(); await b.close()
    print("\n" + ("OFFLINE SMOKE PASSED" if not fails else "OFFLINE SMOKE FAILED: "+"; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
