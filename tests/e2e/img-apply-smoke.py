#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #30 图片/应用题补充 端到端冒烟（本地 wip，未推送）：
# 1) 图片题题干内 SVG 真实渲染（宽高>0、SVG 命名空间正确）：#30 新增 11 题（电工 img-ee-06..12 / 计网 img-net-06..09）
#    + #36 补覆盖旧 SVG 题 img-net-01..05（其 xmlns 历史写作全角 http://www.w3.org／2000／svg，text/html 下浏览器按 <svg> 标签名正确进入 SVG 命名空间，e2e 固化该容错事实）；
# 2) 桌面 1280 与移动 390 均无横向溢出；
# 3) 桌面抽样点击正确选项并提交，results=true（答案/选项可判分，防数据错配）；
# 4) 无 JS 错误；截图目检。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
IDS = [
    "img-ee-06", "img-ee-07", "img-ee-08", "img-ee-09", "img-ee-10", "img-ee-11", "img-ee-12",
    "img-net-01", "img-net-02", "img-net-03", "img-net-04", "img-net-05",
    "img-net-06", "img-net-07", "img-net-08", "img-net-09",
]
# 桌面抽样判分：qid -> 选项按钮文本匹配子串（含 #36 旧题 img-net-01/02）
GRADE = [("img-ee-06", "-6V"), ("img-net-07", "192"), ("img-net-01", "网络层"), ("img-net-02", "不同网段")]

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def check_context(b, width, height, mobile, fails, shots):
    ctx = await b.new_context(
        viewport={"width": width, "height": height},
        is_mobile=mobile, has_touch=mobile, device_scale_factor=2 if mobile else 1,
    )
    pg = await ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2401",
        timeout=60000,
    )
    await pg.wait_for_timeout(400)
    tag = "移动" if mobile else "桌面"

    for qid in IDS:
        await pg.evaluate(f"""() => window.__debug.startSession({{ids:['{qid}'], limit:1, title:'图片题冒烟'}})""")
        await pg.wait_for_timeout(420)
        info = await pg.evaluate("""() => {
          const stem = document.querySelector('.q-stem');
          const svgs = [...document.querySelectorAll('.q-stem svg')];
          const big = svgs.filter(s => { const r = s.getBoundingClientRect(); return r.width >= 60 && r.height >= 30; });
          const de = document.documentElement;
          const r0 = big[0] ? big[0].getBoundingClientRect() : null;
          const nsOk = svgs.some(s => (s.namespaceURI || '').endsWith('/2000/svg'));
          return {
            hasStem: !!stem, svg: svgs.length, big: big.length,
            w: r0 ? Math.round(r0.width) : 0, h: r0 ? Math.round(r0.height) : 0,
            overflow: de.scrollWidth - window.innerWidth, nsOk
          };
        }""")
        ok = info["hasStem"] and info["svg"] >= 1 and info["big"] >= 1 and info["w"] > 0 and info["h"] > 0 and info["overflow"] <= 1 and info["nsOk"]
        log(ok, f"[{tag}] {qid} SVG={info['svg']} 大图={info['big']} {info['w']}x{info['h']} ns={info['nsOk']} 溢出={info['overflow']}")
        if not ok:
            fails.append(f"{tag}:{qid} 渲染/溢出/命名空间异常 {info}")
        if qid in shots:
            try:
                await pg.evaluate("""() => { const s = document.querySelector('.q-stem svg'); if (s) s.scrollIntoView({block:'center'}); }""")
                await pg.wait_for_timeout(150)
                await pg.screenshot(path=os.path.join(SHOT, shots[qid]))
            except Exception as e:
                log(False, f"截图 {qid} 失败：{e}")

    if not mobile:
        for qid, match in GRADE:
            await pg.evaluate(f"""() => window.__debug.startSession({{ids:['{qid}'], limit:1, title:'图片题判分'}})""")
            await pg.wait_for_timeout(420)
            clicked = await pg.evaluate("""(m) => {
              const btns = [...document.querySelectorAll('[data-act="pick"]')];
              const b = btns.find(x => (x.textContent || '').includes(m));
              if (b) { b.click(); return true; }
              return false;
            }""", match)
            await pg.wait_for_timeout(200)
            try:
                await pg.click('[data-act="submit"]', timeout=3000)
            except Exception:
                await pg.evaluate("() => { const b = document.querySelector('[data-act=\"submit\"]'); if (b) b.click(); }")
            await pg.wait_for_timeout(650)
            res = await pg.evaluate(f"""() => {{ const s = window.__debug.state.session; return {{result: s.results['{qid}'], submitted: s.submitted}}; }}""")
            ok = clicked and res["result"] is True
            log(ok, f"[桌面判分] {qid} 点选含「{match}」={clicked} → results={res['result']}")
            if not ok:
                fails.append(f"判分 {qid} 失败 clicked={clicked} res={res}")

    log(not errs, f"[{tag}] 无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs:
        fails.append(f"{tag}:JS")
    await ctx.close()

async def main():
    fails = []
    os.makedirs(SHOT, exist_ok=True)
    shots_desktop = {"img-ee-06": "img-apply-desktop-ee06.png", "img-net-07": "img-apply-desktop-net07.png"}
    shots_mobile = {"img-net-08": "img-apply-mobile-net08.png"}
    async with async_playwright() as p:
        b = await p.chromium.launch(
            executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
        )
        await check_context(b, 1280, 900, False, fails, shots_desktop)
        await check_context(b, 390, 844, True, fails, shots_mobile)
        await b.close()
    print("\n" + ("IMG-APPLY SMOKE PASSED" if not fails else "IMG-APPLY SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
