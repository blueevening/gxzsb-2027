#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""V5.3.26 登录入口策略回归（本地冒烟，不进 CI）。

产品约定：
1) 全新用户打开任意内页（#/home、#/bank…）先显示登录页，hash 落到 #/login，底部导航隐藏；
2) 点「免登录进入，先逛逛」后写 gxzsb.guest=1 并进入首页；
3) 游客刷新 / 直达内页都不再弹登录页；
4) 游客在「我的」页看到「登录 / 注册」入口，不显示「退出登录」；
5) 桌面 + 移动双端截图。

运行：
  python3 -m http.server 8194 --bind 127.0.0.1   # 仓库根目录
  python3 tests/e2e/login-gate-smoke.py
"""
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)

fails = []
def log(a, b):
    # 兼容 log(ok, msg) 与 log(msg, ok) 两种调用顺序
    if isinstance(a, str):
        m, ok = a, b
    else:
        ok, m = a, b
    print(("  PASS " if ok else "  FAIL ") + m)
    if not ok:
        fails.append(m)

async def wait_login(pg, timeout=15000):
    await pg.wait_for_selector(".login-wrap [data-act='guest']", timeout=timeout)
    await pg.wait_for_timeout(500)  # 等 #app>* 的 pageIn 入场动画(0.2s)结束

async def wait_home(pg, timeout=15000):
    await pg.wait_for_function(
        "() => !document.querySelector('.login-wrap') && document.querySelectorAll('#tabbar .tab-item').length > 0",
        timeout=timeout)
    await pg.wait_for_timeout(600)

async def blur_focus(pg):
    await pg.evaluate("() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }")

async def run_desktop(b):
    print("[桌面 1280x900]")
    ctx = await b.new_context(viewport={"width": 1280, "height": 900}, service_workers="block")
    pg = await ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))

    # 1) 新用户打开 #/home → 登录页
    await pg.goto(BASE + "#/home", wait_until="domcontentloaded")
    await wait_login(pg)
    h = await pg.evaluate("() => location.hash")
    hidden = await pg.evaluate("() => document.getElementById('tabbar').classList.contains('is-hidden')")
    log("#/home 未登录先显示登录页（hash=%s）" % h, h == "#/login")
    log("登录页隐藏底部导航", hidden)
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-login-desktop.png"))

    # 1.5) SDK 就绪/会话恢复等异步回调不得重绘登录页、清空已输入内容
    await pg.fill("#loginEmail", "tester@example.com")
    await pg.fill("#loginPwd", "secret123")
    await pg.wait_for_timeout(3500)
    kept = await pg.evaluate("() => ({e: document.getElementById('loginEmail').value, p: document.getElementById('loginPwd').value})")
    log("登录页输入不被异步重绘清空", kept["e"] == "tester@example.com" and kept["p"] == "secret123")

    # 2) 免登进入
    await pg.click(".login-wrap [data-act='guest']")
    await wait_home(pg)
    guest = await pg.evaluate("() => localStorage.getItem('gxzsb.guest')")
    log("点免登后进入首页且写入 guest 标记", guest == "1")
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-home-desktop.png"))

    # 3) 刷新后仍是游客，不弹登录
    await pg.reload(wait_until="domcontentloaded")
    await wait_home(pg)
    log("刷新后保持游客首页，不再弹登录", True)

    # 4) 我的页游客入口
    await pg.evaluate("() => { location.hash = '#/me'; }")
    await pg.wait_for_selector(".me-page", timeout=10000)
    await pg.wait_for_timeout(400)
    sync_login = await pg.locator(".sync-guest [data-nav='login']").count()
    dup_row = await pg.locator(".me-page .row-item[data-nav='login']").count()
    logout_btn = await pg.locator(".me-page [data-act='logout']").count()
    log("我的页上方同步卡片有「去登录同步」入口", sync_login >= 1)
    log("设置列表不再重复渲染登录/注册行", dup_row == 0)
    log("我的页游客不显示「退出登录」", logout_btn == 0)
    await blur_focus(pg)
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-me-guest-desktop.png"))
    await pg.locator(".sync-guest [data-nav='login']").scroll_into_view_if_needed()
    await pg.wait_for_timeout(400)
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-me-loginentry-desktop.png"))

    # 5) 点上方登录入口回到登录页
    await pg.click(".sync-guest [data-nav='login']")
    await wait_login(pg)
    h2 = await pg.evaluate("() => location.hash")
    log("我的页登录入口跳到登录页（hash=%s）" % h2, h2 == "#/login")

    # 6) 深色模式登录页
    await pg.evaluate("() => document.documentElement.setAttribute('data-theme','dark')")
    await pg.wait_for_timeout(500)
    await blur_focus(pg)
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-login-dark-desktop.png"))

    log("桌面流程无严重 JS 错误" + ("：" + errs[:2] if errs else ""), not errs)
    await ctx.close()

async def run_mobile(b):
    print("[移动 390x844]")
    ctx = await b.new_context(viewport={"width": 390, "height": 844},
                               is_mobile=True, has_touch=True, service_workers="block")
    pg = await ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))

    # 1) 未登录直达内页 #/bank → 拦截到登录页
    await pg.goto(BASE + "#/bank", wait_until="domcontentloaded")
    await wait_login(pg)
    h = await pg.evaluate("() => location.hash")
    log("未登录直达 #/bank 被拦到登录页（hash=%s）" % h, h == "#/login")
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-login-mobile.png"))

    # 2) 免登进入首页
    await pg.click(".login-wrap [data-act='guest']")
    await wait_home(pg)
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-home-mobile.png"))

    # 3) 游客访问错题页等内页不被拦
    await pg.evaluate("() => { location.hash = '#/wrong'; }")
    await pg.wait_for_timeout(1200)
    still_login = await pg.locator(".login-wrap").count()
    log("游客访问 #/wrong 不再被拦回登录页", still_login == 0)

    # 4) 我的页截图（顶部 + 上方同步卡片登录入口）
    await pg.evaluate("() => { location.hash = '#/me'; }")
    await pg.wait_for_selector(".me-page", timeout=10000)
    await pg.wait_for_timeout(600)
    await blur_focus(pg)
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-me-guest-mobile.png"))
    await pg.locator(".sync-guest [data-nav='login']").scroll_into_view_if_needed()
    await pg.wait_for_timeout(400)
    await pg.screenshot(path=os.path.join(SHOT, "login-gate-me-loginentry-mobile.png"))

    log("移动流程无严重 JS 错误" + ("：" + errs[:2] if errs else ""), not errs)
    await ctx.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
                                    args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run_desktop(b)
        await run_mobile(b)
        await b.close()
    print("\n" + ("LOGIN-GATE SMOKE PASSED" if not fails else "LOGIN-GATE SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
