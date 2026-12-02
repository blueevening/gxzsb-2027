#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# P1②-b 模考交卷回看 calc/apply 自评 UI 端到端冒烟（fix/normans-v519）：
#  1) math-full 交卷后「逐题回看」，calc/apply 不再误显“✓ 回答正确”（占位 results=true 非真实判分），
#     而显示“主观题待自评”+ 参考答案 + 我答对了/需加强 按钮；
#  2) 点 self-ok -> results=true/scores=1/selfAssessed，反馈“已自评：答对”；再点 self-bad 改判 ->
#     results=false/scores=0 且 record 进错题本（prev 变化才纠正）；
#  3) 切到下一道 calc/apply 仍为待自评（不串题）；
#  4) 移动 390 宽回看页按钮可见、无横向溢出；无严重 JS 错误。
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
  return { i: s.i, type: 'skip:' + q.type };
}"""

SUBJ_IDX_JS = """() => {
  const s = window.__debug.state.session;
  return s.q.map((q, i) => ({ i, type: q.type, id: q.id }))
    .filter(x => x.type === 'calc' || x.type === 'apply');
}"""

FEEDBACK_JS = """() => {
  const fb = [...document.querySelectorAll('.practice-wrap .feedback')].map(e => e.textContent.trim());
  return {
    fb: fb.join(' | '),
    hasOkBtn: !!document.querySelector('.practice-wrap [data-act="self-ok"]'),
    hasBadBtn: !!document.querySelector('.practice-wrap [data-act="self-bad"]'),
    hasRef: !!document.querySelector('.practice-wrap .ref-answer'),
    overflow: document.documentElement.scrollWidth - window.innerWidth
  };
}"""

STATE_JS = """(id) => {
  const s = window.__debug.state.session;
  return {
    result: s.results[id],
    score: s.scores && s.scores[id],
    assessed: !!(s.selfAssessed && s.selfAssessed[id]),
    inWrong: !!(window.__debug.state.wrong && window.__debug.state.wrong[id])
  };
}"""

async def answer_and_submit(pg, n):
    for idx in range(n):
        await pg.evaluate(f"""()=>{{const b=document.querySelector('[data-act="goto"][data-i="{idx}"]'); if(b){{b.click();return true;}}return false;}}""")
        await pg.wait_for_timeout(160)
        await pg.evaluate(ANSWER_JS)
    await pg.wait_for_timeout(350)
    await pg.click('[data-act="submit-exam"]')
    await pg.wait_for_timeout(650)
    try:
        await pg.get_by_role("button", name="确认交卷").first.click(timeout=4000)
    except Exception:
        try:
            await pg.get_by_text("确认交卷", exact=False).first.click(timeout=3000)
        except Exception:
            pass
    await pg.wait_for_function("() => document.body.innerText.includes('客观题得分')", timeout=15000)
    await pg.wait_for_timeout(450)

async def goto_idx(pg, idx):
    await pg.evaluate(f"""()=>{{const b=document.querySelector('[data-act="goto"][data-i="{idx}"]'); if(b) b.click();}}""")
    await pg.wait_for_timeout(320)

async def run_ctx(b, viewport, mobile, label, fails):
    ctx = await b.new_context(viewport=viewport, is_mobile=mobile, has_touch=mobile,
                              device_scale_factor=2 if mobile else 1)
    pg = await ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(BASE, wait_until="domcontentloaded")
    await pg.wait_for_function(
        "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
        timeout=60000)
    await pg.wait_for_timeout(350)
    await pg.evaluate("()=>{ if(window.__debug&&window.__debug.state) window.__debug.state.practiceMode='test'; }")
    await start_exam(pg, "math-full")
    await pg.wait_for_timeout(650)
    n = await pg.evaluate("()=>window.__debug.state.session.q.length")
    await answer_and_submit(pg, n)

    await pg.click('[data-act="review-exam"]')
    await pg.wait_for_selector(".practice-wrap", timeout=15000)
    await pg.wait_for_timeout(600)

    subj = await pg.evaluate(SUBJ_IDX_JS)
    print(f"  [{label}] calc/apply 题数={len(subj)} 前3={[(x['i'],x['type']) for x in subj[:3]]}")
    if len(subj) < 2:
        log(False, f"[{label}] 至少 2 道 calc/apply 供回看（实际 {len(subj)}）")
        fails.append(label + ":subj-count")
        await ctx.close(); return

    first = subj[0]
    await goto_idx(pg, first["i"])
    fb = await pg.evaluate(FEEDBACK_JS)
    print(f"  [{label}] 首题反馈: {fb['fb'][:180]}")
    log("待自评" in fb["fb"], f"[{label}] calc/apply 回看显示「主观题待自评」")
    if "待自评" not in fb["fb"]: fails.append(label + ":pending-text")
    log("回答正确" not in fb["fb"], f"[{label}] 不再误显「✓ 回答正确」占位")
    if "回答正确" in fb["fb"]: fails.append(label + ":misleading-ok")
    log(fb["hasOkBtn"] and fb["hasBadBtn"], f"[{label}] 显示 self-ok/self-bad 自评按钮")
    if not (fb["hasOkBtn"] and fb["hasBadBtn"]): fails.append(label + ":self-btns")
    log(fb["hasRef"], f"[{label}] 显示参考答案块")
    if not fb["hasRef"]: fails.append(label + ":ref")
    log(fb["overflow"] <= 1, f"[{label}] 回看页无横向溢出（{fb['overflow']}px）")
    if fb["overflow"] > 1: fails.append(label + ":overflow")
    await pg.screenshot(path=os.path.join(SHOT, f"math-subj-review-{label}-pending.png"), full_page=True)

    if not mobile:
        # 自评答对
        await pg.click('[data-act="self-ok"]')
        await pg.wait_for_timeout(350)
        st = await pg.evaluate(STATE_JS, first["id"])
        fb2 = await pg.evaluate(FEEDBACK_JS)
        log(st["result"] is True and st["score"] == 1 and st["assessed"] is True,
            f"[desktop] self-ok 后 results=true/scores=1/selfAssessed（{st}）")
        if not (st["result"] is True and st["score"] == 1 and st["assessed"] is True): fails.append("desktop:self-ok-state")
        log("已自评：答对" in fb2["fb"], "[desktop] 反馈变为「已自评：答对」")
        if "已自评：答对" not in fb2["fb"]: fails.append("desktop:self-ok-text")

        # 改判需加强（prev=true -> false，应 record 进错题本）
        await pg.click('[data-act="self-bad"]')
        await pg.wait_for_timeout(350)
        st2 = await pg.evaluate(STATE_JS, first["id"])
        fb3 = await pg.evaluate(FEEDBACK_JS)
        log(st2["result"] is False and st2["score"] == 0 and st2["inWrong"] is True,
            f"[desktop] self-bad 改判 results=false/scores=0/进错题本（{st2}）")
        if not (st2["result"] is False and st2["score"] == 0 and st2["inWrong"] is True): fails.append("desktop:self-bad-state")
        log("已自评：需加强" in fb3["fb"], "[desktop] 反馈变为「已自评：需加强」")
        if "已自评：需加强" not in fb3["fb"]: fails.append("desktop:self-bad-text")
        await pg.screenshot(path=os.path.join(SHOT, "math-subj-review-desktop-assessed.png"), full_page=True)

        # 切到下一道主观题：仍待自评、不串题
        second = subj[1]
        await goto_idx(pg, second["i"])
        st3 = await pg.evaluate(STATE_JS, second["id"])
        fb4 = await pg.evaluate(FEEDBACK_JS)
        log(st3["assessed"] is False and "待自评" in fb4["fb"],
            f"[desktop] 切到第 2 道 calc/apply 仍待自评（assessed={st3['assessed']}）")
        if st3["assessed"] or "待自评" not in fb4["fb"]: fails.append("desktop:no-cross-talk")

    log(not errs, f"[{label}] 无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
    if errs: fails.append(label + ":js")
    await ctx.close()

async def main():
    fails = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        await run_ctx(b, {"width": 1280, "height": 900}, False, "desktop", fails)
        await run_ctx(b, {"width": 390, "height": 844}, True, "mobile", fails)
        await b.close()
    print("\n" + ("MATH-SUBJ-REVIEW SMOKE PASSED" if not fails else "MATH-SUBJ-REVIEW SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
