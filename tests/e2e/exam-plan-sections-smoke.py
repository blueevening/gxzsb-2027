#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# P1② 组卷结构冒烟（fix/normans-v519）：验证单科目卷 fill section 不再被 q.blanks 防御条件误伤。
#  - math-full：single10 + fill4 + calc7 + apply2 = 23 题 / 150 分（修复前缺 fill4，仅 19 题 / 130 分）
#  - ee/c/net-special：single10 + judge5 + fill10 + calc2 = 27 题 / 100 分（修复前各缺 fill10，仅 17 题）
#  - major-combined(bySubject)：三科各 27 题 = 81 题 / 300 分（本就走 bySubject 分支，回归守护）
# 只组卷、不交卷；桌面视口，纯数据结构断言。
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")

EXPECT = {
    "math-full":       {"n": 23, "types": {"single": 10, "fill": 4, "calc": 7, "apply": 2}, "full": 150, "fillEach": 5,   "fillBlanks": False},
    "ee-special":      {"n": 27, "types": {"single": 10, "judge": 5, "fill": 10, "calc": 2}, "full": 100, "fillEach": 2, "fillBlanks": False},
    "c-special":       {"n": 27, "types": {"single": 10, "judge": 5, "fill": 10, "calc": 2}, "full": 100, "fillEach": 2, "fillBlanks": False},
    "net-special":     {"n": 27, "types": {"single": 10, "judge": 5, "fill": 10, "calc": 2}, "full": 100, "fillEach": 2, "fillBlanks": False},
    "major-combined":  {"n": 81, "types": {"single": 30, "judge": 15, "fill": 30, "calc": 6}, "full": 300, "fillEach": 2, "fillBlanks": False},
}

STRUCT_JS = """() => {
  const s = window.__debug.state.session;
  if (!s || !s.exam) return null;
  const qs = s.q;
  const types = {};
  const fillInfo = [];
  let scoreSum = 0;
  qs.forEach(q => {
    types[q.type] = (types[q.type] || 0) + 1;
    const sc = (s.exam.scoreOf && s.exam.scoreOf[q.id]) || 0;
    scoreSum += sc;
    if (q.type === 'fill') fillInfo.push({ id: q.id, score: sc, blanks: Array.isArray(q.blanks) ? q.blanks.length : 0 });
  });
  return { n: qs.length, types, scoreSum: Math.round(scoreSum * 100) / 100, fillInfo, planId: s.exam.planId };
}"""

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

async def main():
    fails = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        for planId, exp in EXPECT.items():
            ctx = await b.new_context(viewport={"width": 1280, "height": 900})
            pg = await ctx.new_page()
            errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(BASE, wait_until="domcontentloaded")
            await pg.wait_for_function(
                "() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391",
                timeout=60000)
            await pg.wait_for_timeout(300)
            # 首页快捷区只含公共卷/专业合卷；ee/c/net-special 入口在完整模考视图。
            # 真实按钮优先，缺失时注入临时按钮触发同一 document 委托 exam 处理器（组卷逻辑等价）。
            await pg.evaluate("""(pid) => {
              let b = document.querySelector(`[data-act="exam"][data-plan="${pid}"]`);
              if (!b) {
                b = document.createElement('button');
                b.setAttribute('data-act', 'exam');
                b.setAttribute('data-plan', pid);
                b.textContent = 'e2e-inject';
                document.body.appendChild(b);
              }
              if (b.disabled) b.removeAttribute('disabled');
              b.click();
            }""", planId)
            await pg.wait_for_selector(".practice-wrap", timeout=30000)
            await pg.wait_for_function(
                "() => window.__debug.state.session && window.__debug.state.session.exam && window.__debug.state.session.q.length>0",
                timeout=15000)
            await pg.wait_for_timeout(300)
            st = await pg.evaluate(STRUCT_JS)
            print(f"  [{planId}] n={st['n']} types={st['types']} scoreSum={st['scoreSum']} fill={len(st['fillInfo'])}")

            ok_n = st["n"] == exp["n"]
            log(ok_n, f"{planId} 组卷题数 {st['n']}=={exp['n']}")
            if not ok_n:
                fails.append(planId + ":n")

            ok_t = all(st["types"].get(k, 0) == v for k, v in exp["types"].items()) and sum(st["types"].values()) == exp["n"]
            log(ok_t, f"{planId} 题型分布 {st['types']} 符合 {exp['types']}")
            if not ok_t:
                fails.append(planId + ":types")

            ok_s = abs(st["scoreSum"] - exp["full"]) < 0.01
            log(ok_s, f"{planId} 分值合计 {st['scoreSum']}=={exp['full']}")
            if not ok_s:
                fails.append(planId + ":score")

            fills = st["fillInfo"]
            ok_f = (len(fills) == exp["types"]["fill"]
                    and all(abs(f["score"] - exp["fillEach"]) < 0.01
                            and ((f["blanks"] > 0) == exp["fillBlanks"]) for f in fills))
            log(ok_f, f"{planId} fill 共 {len(fills)} 题、每题 {exp['fillEach']} 分、单空(无 blanks)={not exp['fillBlanks']}")
            if not ok_f:
                fails.append(planId + ":fill")

            log(not errs, f"{planId} 无严重 JS 错误" + (f"：{errs[:2]}" if errs else ""))
            if errs:
                fails.append(planId + ":js")
            await ctx.close()
        await b.close()

    print("\n" + ("EXAM-PLAN-SECTIONS SMOKE PASSED" if not fails else "EXAM-PLAN-SECTIONS SMOKE FAILED: " + "; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
