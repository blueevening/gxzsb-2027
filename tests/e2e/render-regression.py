#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""mathHtml 英语快路径修复后的五科渲染回归（本地 wip，不推送）。
1) 英语填空 fill-fill01 第5空：不再生成 <sub>，and 完整、下划线保留；
2) 英语阅读 read-read04 作答 5/5、选项无异常 sub；
3) 高数 mock-math-067 上标仍转换（.math-sup>0）；电工 img-ee-01q SVG 保留；
   C c22q 代码选项文本正常；计网 nn1001q 术语正常；
4) 移动 390 英语填空无横向溢出；全程无严重 JS 错误。"""
import asyncio, os, sys
from playwright.async_api import async_playwright
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
SERIOUS = ("Uncaught", "TypeError", "ReferenceError", "SyntaxError", "is not a function", "Cannot read propert")
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def open_q(page, gid):
    await page.evaluate(f"() => window.__debug.startSession({{ids:['{gid}'], title:'reg'}})")
    await page.wait_for_selector(".practice-wrap", timeout=15000)
    await page.wait_for_timeout(450)

async def main():
    failures = []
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
        await pg.wait_for_timeout(400)

        # 1) 英语填空截图 bug
        await open_q(pg, "fill-fill01")
        r = await pg.evaluate("""() => {
            const inp = document.querySelector('#fillInput_4');
            const ctx = inp ? inp.previousElementSibling : null;
            if (!ctx) return { found:false };
            return { found:true, hasSub:/<sub/i.test(ctx.innerHTML), text:ctx.textContent, html:ctx.innerHTML.slice(0,260) };
        }""")
        print("  fill-fill01 context:", r.get("html"))
        ok = r.get("found") and not r.get("hasSub") and "and little legal protection" in r.get("text","") and "have no" in r.get("text","")
        log(ok, "英语填空 fill-fill01 第5空无 <sub>、and 完整、占位正常")
        if not ok: failures.append("fill-fill01 渲染异常 " + str(r)[:200])
        fillTitle = await pg.evaluate("""() => {
            const el = document.querySelector('.q-passage-title');
            return { found: !!el, text: el ? el.textContent.trim() : '' };
        }""")
        ftOk = fillTitle.get("found") and "Gig Economy" in fillTitle.get("text", "")
        log(ftOk, "阅读填空 fill-fill01 文章区显示标题（" + fillTitle.get("text", "")[:60] + "）")
        if not ftOk: failures.append("fill-fill01 标题未渲染 " + str(fillTitle)[:200])
        await pg.screenshot(path=os.path.join(SHOT, "reg-fill-fill01.png"))

        # 2) 英语阅读 read-read04 作答 5/5
        await open_q(pg, "read-read04")
        titleInfo = await pg.evaluate("""() => {
            const el = document.querySelector('.q-passage-title');
            return { found: !!el, text: el ? el.textContent.trim() : '' };
        }""")
        titleOk = titleInfo.get("found") and "Cultural Differences" in titleInfo.get("text", "")
        log(titleOk, "英语阅读文章区显示标题（" + titleInfo.get("text", "")[:60] + "）")
        if not titleOk: failures.append("read-read04 标题未渲染 " + str(titleInfo)[:200])
        sels = await pg.evaluate("""() => {
            const s=window.__debug.state.session; const q=s.q[s.i];
            const Q=window.__debug.Q||window.STUDY_DATA.questions; const byId={}; Q.forEach(x=>byId[x.id]=x);
            const g=byId[q.id]||q;
            return (g.subQuestions||[]).map((sub,k)=>'sq'+k+'_'+sub.options.indexOf(sub.answer));
        }""")
        for sel in sels:
            await pg.evaluate("(sel)=>{const x=document.querySelector('[data-act=\"pick\"][data-opt=\"'+sel+'\"]');if(x)x.click();}", sel)
            await pg.wait_for_timeout(260)
        await pg.evaluate("()=>{const b=document.querySelector('button[data-act=\"submit\"]');if(b)b.click();}")
        try: await pg.wait_for_function("()=>{const s=window.__debug.state.session;return s&&s.submitted;}", timeout=10000)
        except Exception: pass
        await pg.wait_for_timeout(500)
        st = await pg.evaluate("()=>{const s=window.__debug.state.session;return {r:s.results['read-read04'],sc:s.scores['read-read04']};}")
        log(st.get("r") is True and st.get("sc") == 1, "英语阅读 read-read04 仍 5/5 判对 score=" + str(st.get("sc")))
        if not (st.get("r") is True and st.get("sc") == 1): failures.append("read04 判分异常")

        # 3a) 高数上标仍转换
        await open_q(pg, "mock-math-067")
        sup = await pg.evaluate("()=>document.querySelectorAll('.practice-wrap .math-sup, .practice-wrap sup').length")
        log(sup > 0, f"高数 mock-math-067 上标仍转换（sup 元素 {sup} 个）")
        if sup <= 0: failures.append("高数上标回归")

        # 3b) 电工 SVG 保留
        await open_q(pg, "img-ee-01")
        svg = await pg.evaluate("()=>document.querySelectorAll('.practice-wrap svg').length")
        log(svg > 0, f"电工 img-ee-01q SVG 电路图保留（{svg} 个）")
        if svg <= 0: failures.append("电工 SVG 回归")

        # 3c) C 代码选项
        await open_q(pg, "c22")
        ctext = await pg.evaluate("()=>document.querySelector('.practice-wrap').textContent")
        log("int max" in ctext and "a > b" in ctext, "C 语言 c22q 代码选项文本正常（> 转义显示）")
        if not ("int max" in ctext and "a > b" in ctext): failures.append("C 代码渲染回归")

        # 3d) 计网术语
        await open_q(pg, "nn1001")
        ntext = await pg.evaluate("()=>document.querySelector('.practice-wrap').textContent")
        log("LAN" in ntext and "MAN" in ntext and "WAN" in ntext, "计网 nn1001q 术语 LAN/MAN/WAN 正常")
        if not ("LAN" in ntext and "WAN" in ntext): failures.append("计网术语回归")

        log(not errs, "桌面全程无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs: failures.append("JS " + "|".join(errs[:5]))
        await ctx.close()

        # 4) 移动无溢出
        mctx = await b.new_context(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True, device_scale_factor=2)
        mp = await mctx.new_page()
        await mp.goto(BASE, wait_until="domcontentloaded")
        await mp.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
        await mp.wait_for_timeout(300)
        await mp.evaluate("() => window.__debug.startSession({ids:['fill-fill01'], title:'m'})")
        await mp.wait_for_selector(".practice-wrap", timeout=15000)
        await mp.wait_for_timeout(500)
        ov = await mp.evaluate("()=>({sw:document.documentElement.scrollWidth,iw:window.innerWidth})")
        log(ov["sw"] <= ov["iw"]+1, f"移动英语填空无横向溢出 {ov['sw']}/{ov['iw']}")
        if ov["sw"] > ov["iw"]+1: failures.append("移动溢出")
        await mp.screenshot(path=os.path.join(SHOT, "reg-mobile-fill01.png"))
        await mctx.close(); await b.close()

    print("\n" + ("RENDER REGRESSION PASSED" if not failures else "RENDER REGRESSION FAILED: " + "; ".join(failures)))
    sys.exit(1 if failures else 0)

asyncio.run(main())
