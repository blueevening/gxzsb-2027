#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# english-full 全答对端到端冒烟（本地 wip）：用答题卡 goto 逐题跳转，自动作答全部客观题
# （词汇单选/阅读/填空），主观题跳过；交卷后断言客观得分 100/100、主观待评 50、未答 0。
import asyncio, os, sys
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _exam_nav import start_exam
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

ANSWER_JS = """() => {
  const s=window.__debug.state.session; const q=s.q[s.i];
  if(q.type==='reading' && Array.isArray(q.subQuestions)){
    q.subQuestions.forEach((sub,k)=>{ const oi=sub.options.indexOf(sub.answer);
      const b=document.querySelector(`[data-act="pick"][data-opt="sq${k}_${oi}"]`); if(b) b.click(); });
    return {i:s.i,type:'reading'};
  }
  if(q.blanks && Array.isArray(q.blanks)){
    q.blanks.forEach((bb,k)=>{ const inp=document.getElementById('fillInput_'+k);
      if(inp){ const v=Array.isArray(bb.answer)?bb.answer[0]:bb.answer; inp.value=String(v==null?'':v);
        inp.dispatchEvent(new Event('input',{bubbles:true})); } });
    return {i:s.i,type:'fill'};
  }
  if(q.type==='single'||q.type==='judge'){
    const ans=String(q.answer);
    const btns=[...document.querySelectorAll('.practice-wrap [data-act="pick"]')].filter(x=>!(x.getAttribute('data-opt')||'').startsWith('sq'));
    const t=btns.find(x=>x.dataset.opt===ans)||btns.find(x=>x.getAttribute('data-opt')===ans);
    if(t) t.click();
    return {i:s.i,type:q.type,clicked:!!t};
  }
  return {i:s.i,type:'skip:'+q.type};
}"""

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

        counts = {}
        bad_idx = []
        for idx in range(n):
            jumped = await pg.evaluate(f"""()=>{{const b=document.querySelector('[data-act="goto"][data-i="{idx}"]'); if(b){{b.click();return true;}}return false;}}""")
            await pg.wait_for_timeout(200)
            r = await pg.evaluate(ANSWER_JS)
            counts[r["type"]] = counts.get(r["type"], 0) + 1
            if r["i"] != idx or (r["type"] in ("single", "judge") and not r.get("clicked")):
                bad_idx.append((idx, r))
        print("  作答统计:", counts, "异常:", bad_idx[:5])
        log(not bad_idx, f"全部 {n} 题逐题 goto 并作答（客观题均点中）")

        await pg.wait_for_timeout(400)
        await pg.click('[data-act="submit-exam"]')
        await pg.wait_for_timeout(700)
        try:
            await pg.get_by_role("button", name="确认交卷").first.click(timeout=4000)
        except Exception:
            try: await pg.get_by_text("确认交卷", exact=False).first.click(timeout=3000)
            except Exception: pass
        await pg.wait_for_function("() => document.body.innerText.includes('客观题得分')", timeout=15000)
        await pg.wait_for_timeout(500)
        txt = await pg.inner_text("body")
        await pg.screenshot(path=os.path.join(SHOT, "exam-full-correct-report.png"), full_page=True)
        print("  报告片段:", " ".join(txt.split())[:240])

        log("客观题得分：100 / 100" in txt, "客观题全对得 100/100")
        log("主观题待自评：50 分（10 题）" in txt, "主观题 50 分待自评")
        log("含未答 0" in txt, "未答计数为 0")
        log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs: fails.append("JS")
        if "客观题得分：100 / 100" not in txt: fails.append("客观分非100")
        if "含未答 0" not in txt: fails.append("未答非0")
        if bad_idx: fails.append("作答异常")
        await ctx.close(); await b.close()

    print("\n" + ("EXAM FULL-CORRECT SMOKE PASSED" if not fails else "EXAM FULL-CORRECT SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
