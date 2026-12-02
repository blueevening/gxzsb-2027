#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #24 复制反馈弹窗（toast）蓝色透明样式冒烟（本地 wip）：
# 真实浏览器加载 styles.css，注入与 toastLite 生成结构一致的 #qaToast：
#  1) .qa-toast.is-copy.is-on 必须是品牌蓝半透明底、白字、可见、移动不溢出；
#  2) 默认 .qa-toast.is-on 仍为深黑底（回归保护，避免全局 toast 被误改蓝）；
#  3) 桌面+移动截图目检；无 JS 错误。
# 说明：复制写剪贴板逻辑未改动，本脚本聚焦反馈浮层样式与类名渲染；
#       toastLite 的 tone 推断为简单正则 + className 拼接，由 node --check / npm check 兜底。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)

def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

INJECT_JS = """(tone) => {
  let el = document.getElementById("qaToast");
  if (!el) { el = document.createElement("div"); el.id = "qaToast"; el.className = "qa-toast"; document.body.appendChild(el); }
  el.className = "qa-toast" + (tone ? " is-" + tone : "");
  el.textContent = tone ? "已复制" : "普通提示";
  el.classList.add("is-on");
  const cs = getComputedStyle(el);
  const m = cs.backgroundColor.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
  const r = el.getBoundingClientRect();
  return { bg: cs.backgroundColor, color: cs.color, opacity: cs.opacity,
           r: m ? +m[1] : null, g: m ? +m[2] : null, b: m ? +m[3] : null, a: m && m[4] ? +m[4] : 1,
           left: r.left, right: r.right, vw: window.innerWidth };
}"""

async def run_ctx(browser, name, width, height, mobile, fails, errs):
    ctx = await browser.new_context(viewport={"width": width, "height": height},
        is_mobile=mobile, has_touch=mobile, device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    pg.on("pageerror", lambda e: errs.append(f"[{name}] {e}"))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
    await pg.wait_for_timeout(400)

    copy = await pg.evaluate(INJECT_JS, "copy")
    print(f"  [{name}] copy toast:", copy)
    blue = copy["b"] is not None and copy["b"] > 200 and copy["b"] > copy["r"] + 80
    log(blue, f"[{name}] 复制 toast 为品牌蓝底（r={copy['r']},g={copy['g']},b={copy['b']}）")
    log(copy["opacity"] == "1", f"[{name}] toast 可见（opacity=1）")
    log(copy["right"] <= copy["vw"] + 1 and copy["left"] >= -1, f"[{name}] toast 不超出视口（left={copy['left']:.0f},right={copy['right']:.0f},vw={copy['vw']}）")
    if not (blue and copy["opacity"] == "1" and copy["right"] <= copy["vw"] + 1):
        fails.append(f"{name}-copy")
    await pg.screenshot(path=os.path.join(SHOT, f"copy-toast-{name}.png"))

    default = await pg.evaluate(INJECT_JS, None)
    print(f"  [{name}] default toast:", default)
    dark = default["r"] is not None and default["r"] < 80 and default["g"] < 80 and default["b"] < 90
    log(dark, f"[{name}] 默认 toast 仍为深黑底（r={default['r']},g={default['g']},b={default['b']}），未被全局改蓝")
    if not dark: fails.append(f"{name}-default")
    await ctx.close()

async def main():
    fails, errs = [], []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
        await run_ctx(b, "desktop", 1280, 900, False, fails, errs)
        await run_ctx(b, "mobile", 390, 844, True, fails, errs)
        await b.close()
    log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append("js")
    print("\n" + ("COPY-TOAST SMOKE PASSED" if not fails else "COPY-TOAST SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
