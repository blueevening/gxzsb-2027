#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# P1② 数学模考（math-full）交卷判分端到端冒烟（本地修复分支 fix/normans-v519）：
#  1) 普通 fill（无 q.blanks）模考交卷走 matchAns 自动判分：填标准答案 -> results=true（修复前一律 false/0）；
#  2) calc/apply 主观题交卷不自动判、不 record(false) 进错题本，results=true 占位 + pendingSelfEval；
#  3) 报告口径：客观题全对得满分、主观题单列待自评、未答 0、错题 0；无严重 JS 错误。
# 英语 english-full 既有行为由 exam-full-correct / exam-empty / exam-review 守护，本脚本只覆盖数学卷。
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
    if (inp) { const v = Array.isArray(q.answer) ? q.answer[0] : q.answer; inp.value = String(v == null ? '' : v);
      inp.dispatchEvent(new Event('input', { bubbles: true })); }
    return { i: s.i, type: 'fill-single', filled: !!inp };
  }
  return { i: s.i, type: 'skip:' + q.type }; // calc/apply 主观题跳过作答，交卷后待自评
}"""

STATE_JS = """() => {
  const s = window.__debug.state.session; const qs = s.q;
  const scoreOf = id => (s.exam && s.exam.scoreOf && s.exam.scoreOf[id]) || 1;
  const obj = qs.filter(q => ['single','judge','fill'].includes(q.type));
  const subj = qs.filter(q => ['calc','apply'].includes(q.type));
  const wrong = window.__debug.state.wrong || {};
  return {
    n: qs.length,
    objN: obj.length, subjN: subj.length,
    objFull: obj.reduce((a, q) => a + scoreOf(q.id), 0),
    subjFull: subj.reduce((a, q) => a + scoreOf(q.id), 0),
    objAllTrue: obj.every(q => s.results[q.id] === true),
    objBad: obj.filter(q => s.results[q.id] !== true).map(q => q.id + ':' + s.results[q.id]),
    subjAllPlaceholder: subj.every(q => s.results[q.id] === true && s.pendingSelfEval && s.pendingSelfEval[q.id]),
    subjBad: subj.filter(q => !(s.results[q.id] === true && s.pendingSelfEval && s.pendingSelfEval[q.id])).map(q => q.id),
    subjInWrong: subj.map(q => q.id).filter(id => !!wrong[id]),
    results: s.results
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
            if r["i"] != idx or (r["type"] in ("single", "judge") and not r.get("clicked")) or (r["type"] == "fill-single" and not r.get("filled")):
                bad_idx.append((idx, r))
        print("  作答统计:", counts, "异常:", bad_idx[:5])
        log(not bad_idx, f"全部 {n} 题逐题 goto 并作答（客观题均点中/填入）")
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
        print("  状态:", {k: st[k] for k in ("n", "objN", "subjN", "objFull", "subjFull", "objAllTrue", "subjAllPlaceholder", "subjInWrong")})
        txt = await pg.inner_text("body")
        await pg.screenshot(path=os.path.join(SHOT, "math-exam-fill-report.png"), full_page=True)
        print("  报告片段:", " ".join(txt.split())[:260])

        log(st["objAllTrue"], f"客观题 single/judge/fill 共 {st['objN']} 题交卷全部自动判对（objFull={st['objFull']}）" + (f" 异常:{st['objBad'][:5]}" if st["objBad"] else ""))
        if not st["objAllTrue"]:
            fails.append("客观题未全部自动判对")

        log(st["subjAllPlaceholder"], f"calc/apply 共 {st['subjN']} 题占位待自评（subjFull={st['subjFull']}，pendingSelfEval）")
        if not st["subjAllPlaceholder"]:
            fails.append("主观题占位/待自评标记缺失")

        log(len(st["subjInWrong"]) == 0, f"calc/apply 未被 record 进错题本（污染 {st['subjInWrong'][:5]}）")
        if st["subjInWrong"]:
            fails.append("主观题污染错题本")

        expect_subj = f"主观题待自评：{st['subjFull']} 分（{st['subjN']} 题）"
        log(expect_subj in txt, f"报告含「{expect_subj}」")
        if expect_subj not in txt:
            fails.append("报告主观待自评文案不符")

        log("含未答 0" in txt, "未答计数为 0（calc/apply 主观题不计未答）")
        if "含未答 0" not in txt:
            fails.append("未答计数非 0")

        log("错题（含未答 0）" in txt, "错题数为 0（客观全对 + 主观占位不计错）")
        if "错题（含未答 0）" not in txt:
            fails.append("错题数非 0")

        log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs:
            fails.append("JS")
        await ctx.close()
        await b.close()

    print("\n" + ("MATH-EXAM-FILL SMOKE PASSED" if not fails else "MATH-EXAM-FILL SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
