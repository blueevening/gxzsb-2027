#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #24 背单词沉浸模式底色归一 端到端冒烟（本地 wip）：
# 沉浸全屏/卡片底 #121212、内层单词卡 #1e1e1e、沉浸 topbar 规则同步 #121212；双端无 JS 错误。
# 用动态探针元素读 computed style（不依赖二级路由/单词数据），稳定可复跑。
import asyncio, os, sys
from playwright.async_api import async_playwright
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

PROBE_JS = """() => {
  const bg = (cls) => {
    const e = document.createElement('div'); e.className = cls; document.body.appendChild(e);
    const c = getComputedStyle(e).backgroundColor; e.remove(); return c;
  };
  let topbarOk = false;
  for (const s of document.styleSheets) {
    let rules; try { rules = s.cssRules; } catch (e) { continue; }
    for (const r of rules) {
      if (r.selectorText && r.selectorText.includes('wb-immersive-mode') && r.selectorText.includes('.topbar')
          && /#121212|rgb\\(18,\\s*18,\\s*18\\)/i.test(r.style.cssText)) topbarOk = true;
    }
  }
  return {imm: bg('wb-immersive'), card: bg('wb-card'), inner: bg('wb-card-inner'), topbarOk};
}"""

async def check_ctx(p, viewport, mobile, fails, tag):
    b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
        args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
    kw = {"viewport": viewport}
    if mobile: kw.update(is_mobile=True, has_touch=True, device_scale_factor=2)
    ctx = await b.new_context(**kw)
    pg = await ctx.new_page()
    errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions.length>=2391", timeout=60000)
    await pg.wait_for_timeout(300)
    r = await pg.evaluate(PROBE_JS)
    print(f"  [{tag}] 探针:", r)
    log(r["imm"] == "rgb(18, 18, 18)", f"[{tag}] 沉浸全屏底 .wb-immersive={r['imm']}（#121212）")
    if r["imm"] != "rgb(18, 18, 18)": fails.append(f"{tag} 沉浸底未归一")
    log(r["card"] == "rgb(18, 18, 18)", f"[{tag}] 沉浸卡片底 .wb-card={r['card']}（#121212）")
    if r["card"] != "rgb(18, 18, 18)": fails.append(f"{tag} wb-card 底未归一")
    log(r["inner"] == "rgb(30, 30, 30)", f"[{tag}] 内层单词卡 .wb-card-inner={r['inner']}（#1e1e1e）")
    if r["inner"] != "rgb(30, 30, 30)": fails.append(f"{tag} inner 卡未归一")
    log(r["topbarOk"], f"[{tag}] 沉浸 topbar 规则已同步 #121212")
    if not r["topbarOk"]: fails.append(f"{tag} topbar 未同步")
    if mobile:
        ov = await pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        log(ov <= 1, f"[{tag}] 移动首页无横向溢出（超出 {ov}px）")
        if ov > 1: fails.append(f"{tag} 移动溢出")
    log(not errs, f"[{tag}] 无 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append(f"{tag} JS")
    await ctx.close(); await b.close()

async def main():
    fails=[]
    async with async_playwright() as p:
        await check_ctx(p, {"width":1280,"height":900}, False, fails, "桌面")
        await check_ctx(p, {"width":390,"height":844}, True, fails, "移动")
    print("\n" + ("WORD-IMMERSIVE SMOKE PASSED" if not fails else "WORD-IMMERSIVE SMOKE FAILED: "+"; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
