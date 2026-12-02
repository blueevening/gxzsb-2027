#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# english-full 阅读错选回看冒烟（本地 wip）：故意答错第1篇第1子题，交卷后逐题回看，
# 断言正确选项 is-correct、用户错选 is-wrong（验证 D 修复），其余子题正确。
import asyncio, os, sys
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _exam_nav import start_exam
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def goto_index(pg, idx):
    btn = await pg.query_selector(f'[data-act="goto"][data-i="{idx}"]')
    if btn:
        await btn.click(); await pg.wait_for_timeout(350); return "goto"
    for _ in range(idx + 3):
        cur = await pg.evaluate("()=>window.__debug.state.session.i")
        if cur == idx: return "next"
        try:
            await pg.click('[data-act="next"]', timeout=2000); await pg.wait_for_timeout(220)
        except Exception:
            break
    return "fallback"

async def main():
    fails = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        ctx = await b.new_context(viewport={"width": 1280, "height": 900})
        pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(BASE, wait_until="domcontentloaded")
        await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
        await pg.wait_for_timeout(400)
        await pg.evaluate("()=>{ if(window.__debug&&window.__debug.state) window.__debug.state.practiceMode='test'; }")

        await start_exam(pg, "english-full")
        await pg.wait_for_timeout(600)
        n = await pg.evaluate("()=>window.__debug.state.session.q.length")
        # 找到第一道 reading 的索引
        ridx = await pg.evaluate("""()=>{const s=window.__debug.state.session;return s.q.findIndex(q=>q.type==='reading');}""")
        print("  题数", n, "第一道 reading 索引", ridx)
        how = await goto_index(pg, ridx)
        print("  跳转方式", how)
        await pg.wait_for_timeout(300)

        # 作答 reading：第0子题故意错，其余正确
        ans = await pg.evaluate("""() => {
            const s=window.__debug.state.session; const q=s.q[s.i];
            if(q.type!=='reading') return {ok:false,type:q.type};
            const res=[];
            q.subQuestions.forEach((sub,k)=>{
              let oi=sub.options.indexOf(sub.answer);
              if(k===0) oi=(oi+1)%sub.options.length;
              const btn=document.querySelector(`[data-act="pick"][data-opt="sq${k}_${oi}"]`);
              if(btn){ btn.click(); res.push({k,oi,correct:sub.options.indexOf(sub.answer)}); }
            });
            return {ok:true,res};
        }""")
        print("  作答:", ans)
        log(ans.get("ok") and len(ans.get("res", [])) == 5, "阅读 5 子题均已作答（第1子题故意错）")
        await pg.wait_for_timeout(300)

        # 交卷
        await pg.click('[data-act="submit-exam"]')
        await pg.wait_for_timeout(700)
        try:
            await pg.get_by_role("button", name="确认交卷").first.click(timeout=4000)
        except Exception:
            try: await pg.get_by_text("确认交卷", exact=False).first.click(timeout=3000)
            except Exception: pass
        await pg.wait_for_function("() => document.body.innerText.includes('客观题得分')", timeout=15000)
        await pg.wait_for_timeout(400)
        report_txt = await pg.inner_text("body")
        log("客观题得分" in report_txt and "主观题待自评" in report_txt, "交卷后进入报告（客观/主观口径）")

        # 逐题回看
        await pg.click('[data-act="review-exam"]')
        await pg.wait_for_selector(".practice-wrap", timeout=10000)
        await pg.wait_for_timeout(500)
        await goto_index(pg, ridx)
        await pg.wait_for_timeout(500)
        await pg.screenshot(path=os.path.join(SHOT, "exam-review-reading.png"), full_page=False)

        state = await pg.evaluate("""() => {
            const s=window.__debug.state.session; const q=s.q[s.i];
            if(q.type!=='reading') return {type:q.type};
            const saved=(s.answers[q.id]&&s.answers[q.id].subs)||[];
            const out={type:'reading', saved};
            q.subQuestions.forEach((sub,k)=>{
              const ci=sub.options.indexOf(sub.answer);
              const c=document.querySelector(`[data-opt="sq${k}_${ci}"]`);
              out['sq'+k]={correctHas: !!(c&&c.classList.contains('is-correct'))};
            });
            const woi=saved[0];
            const w=woi!=null?document.querySelector(`[data-opt="sq0_${woi}"]`):null;
            out.sq0.wrongHas=!!(w&&w.classList.contains('is-wrong'));
            return out;
        }""")
        print("  回看高亮:", state)
        if state.get("type") == "reading":
            log(state["sq0"]["correctHas"] and state["sq0"]["wrongHas"], "第1子题：正确项绿、用户错选项红（D 修复）")
            log(all(state[f"sq{k}"]["correctHas"] for k in range(1, 5)), "其余 4 子题正确项均绿")
            if not (state["sq0"]["correctHas"] and state["sq0"]["wrongHas"]): fails.append("阅读错选高亮")
            if not all(state[f"sq{k}"]["correctHas"] for k in range(1,5)): fails.append("其余子题高亮")
        else:
            log(False, "回看未定位到 reading 题（当前 type=" + str(state.get("type")) + "）")
            fails.append("未定位 reading")
        log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs: fails.append("JS")
        await ctx.close(); await b.close()

    print("\n" + ("EXAM REVIEW SMOKE PASSED" if not fails else "EXAM REVIEW SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
