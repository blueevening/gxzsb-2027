#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# P1② fill 答错路径端到端冒烟（fix/normans-v519）：
#  math-full 普通 fill 填“非空错误答案” -> matchAns=false -> results=false 且 record 进错题本；
#  客观得分仅 single 50（fill 0/20），calc/apply 占位不污染错题本；报告错题数=fill 数、未答 0。
#  与 math-exam-fill-smoke.py（全对路径）互补，共同覆盖 submitExam 的 fill 自动判分分支。
import asyncio, os, sys
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _exam_nav import start_exam

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

ANSWER_JS = """() => {
  const s = window.__debug.state.session; const q = s.q[s.i];
  if (q.type === 'reading' && Array.isArray(q.subQuestions)) {
    q.subQuestions.forEach((sub, k) => {
      const oi = sub.options.indexOf(sub.answer);
      const b = document.querySelector(`[data-act="pick"][data-opt="sq${k}_${oi}"]`); if (b) b.click();
    });
    return { i: s.i, type: 'reading' };
  }
  if (q.blanks && Array.isArray(q.blanks)) {
    q.blanks.forEach((bb, k) => {
      const inp = document.getElementById('fillInput_' + k);
      if (inp) { const v = Array.isArray(bb.answer) ? bb.answer[0] : bb.answer; inp.value = String(v == null ? '' : v);
        inp.dispatchEvent(new Event('input', { bubbles: true })); }
    });
    return { i: s.i, type: 'fill-blanks' };
  }
  if (q.type === 'single' || q.type === 'judge') {
    const ans = String(q.answer);
    const btns = [...document.querySelectorAll('.practice-wrap [data-act="pick"]')].filter(x => !(x.getAttribute('data-opt') || '').startsWith('sq'));
    const t = btns.find(x => x.dataset.opt === ans) || btns.find(x => x.getAttribute('data-opt') === ans);
    if (t) t.click();
    return { i: s.i, type: q.type, clicked: !!t };
  }
  if (q.type === 'fill' && !q.blanks) {
    const inp = document.getElementById('fillInput');
    if (inp) { inp.value = 'zzz_wrong_xyz'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
    return { i: s.i, type: 'fill-single-wrong', filled: !!inp };
  }
  return { i: s.i, type: 'skip:' + q.type };
}"""

STATE_JS = """() => {
  const s = window.__debug.state.session; const qs = s.q;
  const scoreOf = id => (s.exam && s.exam.scoreOf && s.exam.scoreOf[id]) || 1;
  const fill = qs.filter(q => q.type === 'fill' && !q.blanks);
  const obj = qs.filter(q => ['single', 'judge', 'fill'].includes(q.type));
  const subj = qs.filter(q => ['calc', 'apply'].includes(q.type));
  const wrong = window.__debug.state.wrong || {};
  return {
    n: qs.length,
    fillN: fill.length,
    fillResults: fill.map(q => s.results[q.id]),
    wrongFill: fill.map(q => q.id).filter(id => !!wrong[id]),
    subjInWrong: subj.map(q => q.id).filter(id => !!wrong[id]),
    wrongTotal: Object.keys(wrong).length,
    objScore: obj.reduce((a, q) => a + (s.results[q.id] === true ? scoreOf(q.id) : 0), 0),
    objFull: obj.reduce((a, q) => a + scoreOf(q.id), 0)
  };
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
        await pg.wait_for_function(
            "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
            timeout=60000)
        await pg.wait_for_timeout(400)
        await pg.evaluate("()=>{ if(window.__debug&&window.__debug.state) window.__debug.state.practiceMode='test'; }")
        await start_exam(pg, "math-full")
        await pg.wait_for_timeout(700)
        n = await pg.evaluate("()=>window.__debug.state.session.q.length")

        counts, bad_idx = {}, []
        for idx in range(n):
            await pg.evaluate(f"""()=>{{const b=document.querySelector('[data-act="goto"][data-i="{idx}"]'); if(b){{b.click();return true;}}return false;}}""")
            await pg.wait_for_timeout(180)
            r = await pg.evaluate(ANSWER_JS)
            counts[r["type"]] = counts.get(r["type"], 0) + 1
            if r["i"] != idx or (r["type"] in ("single", "judge") and not r.get("clicked")) or (r["type"] == "fill-single-wrong" and not r.get("filled")):
                bad_idx.append((idx, r))
        print("  作答统计:", counts, "异常:", bad_idx[:5])
        log(not bad_idx, f"全部 {n} 题逐题 goto 并作答（fill 填错误串）")
        if bad_idx:
            fails.append("作答异常")

        await pg.wait_for_timeout(400)
        await pg.click('[data-act="submit-exam"]')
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

        st = await pg.evaluate(STATE_JS)
        print("  状态:", {k: st[k] for k in ("n", "fillN", "fillResults", "wrongFill", "subjInWrong", "wrongTotal", "objScore", "objFull")})
        txt = await pg.inner_text("body")
        flat = " ".join(txt.split())
        await pg.screenshot(path=os.path.join(SHOT, "math-exam-fill-wrong-report.png"), full_page=True)
        print("  报告片段:", flat[:240])

        log(st["fillN"] == 4, f"math-full 含 4 道普通 fill（实际 {st['fillN']}）")
        if st["fillN"] != 4:
            fails.append("fill 题数")

        log(all(x is False for x in st["fillResults"]), f"4 道 fill 错误答案均判 results=false（{st['fillResults']}）")
        if not all(x is False for x in st["fillResults"]):
            fails.append("fill 答错未判 false")

        log(len(st["wrongFill"]) == st["fillN"], f"答错 fill 全部 record 进错题本（{len(st['wrongFill'])}/{st['fillN']}）")
        if len(st["wrongFill"]) != st["fillN"]:
            fails.append("fill 答错未进错题本")

        log(len(st["subjInWrong"]) == 0, f"calc/apply 未被污染进错题本（{st['subjInWrong'][:5]}）")
        if st["subjInWrong"]:
            fails.append("主观题污染错题本")

        log(st["objScore"] == 50 and st["objFull"] == 70, f"客观得分仅 single 50/70（fill 0/20，实际 {st['objScore']}/{st['objFull']}）")
        if not (st["objScore"] == 50 and st["objFull"] == 70):
            fails.append("客观得分不符")

        log("4 错题（含未答 0）" in flat, "报告错题总数=4、括号内未答=0（fill 有非空错误值，不计未答）")
        if "4 错题（含未答 0）" not in flat:
            fails.append("报告错题文案不符")

        log("客观题得分：50 / 70" in flat, "报告客观题得分 50 / 70")
        if "客观题得分：50 / 70" not in flat:
            fails.append("报告客观得分文案不符")

        log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs:
            fails.append("JS")
        await ctx.close()
        await b.close()

    print("\n" + ("MATH-EXAM-FILL-WRONG SMOKE PASSED" if not fails else "MATH-EXAM-FILL-WRONG SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
