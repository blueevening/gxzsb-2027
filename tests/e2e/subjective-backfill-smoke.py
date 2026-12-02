#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #29 旧主观题结构化回填 端到端冒烟（本地 wip，未推送）：
# 1) 回填题数据字段齐全（score/scorePoints/accept）；
# 2) 练习模式填空/计算走 matchAns：正确答案（含 accept 机械变体）判对；
# 3) 提交后解析面板渲染「评分要点」（scorePoints 消费链路）；
# 4) 错误答案判错（防判分恒真）；无 JS 错误。
import asyncio, os, sys
from playwright.async_api import async_playwright
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def answer_one(pg, qid, val, expect_ok, check_points=False):
    await pg.evaluate(f"""() => window.__debug.startSession({{ids:['{qid}'], limit:1, title:'回填冒烟'}})""")
    await pg.wait_for_timeout(450)
    meta = await pg.evaluate(f"""() => {{
      const q = window.STUDY_DATA.questions.find(x=>x.id==='{qid}');
      return {{id:q.id, score:q.score, pts:(q.scorePoints||[]).length, accept:(q.accept||[]).length, answer:String(q.answer)}};
    }}""")
    await pg.fill("#fillInput", val)
    await pg.wait_for_timeout(150)
    try:
        await pg.click('[data-act="submit"]', timeout=3000)
    except Exception:
        await pg.evaluate("()=>{ const b=document.querySelector('[data-act=\"submit\"]'); if(b) b.click(); }")
    await pg.wait_for_timeout(650)
    res = await pg.evaluate(f"""() => {{
      const s = window.__debug.state.session;
      return {{result:s.results['{qid}'], submitted:s.submitted, hasExp:!!s.showExp}};
    }}""")
    ok = res["result"] is expect_ok
    log(ok, f"{qid} 填「{val}」→ results={res['result']}（期望 {expect_ok}）")
    if not ok:
        return False, meta
    if check_points:
        try:
            await pg.wait_for_function("() => document.body.innerText.includes('评分要点')", timeout=5000)
            dom = await pg.evaluate("""() => {
              const t = document.body.innerText;
              const i = t.indexOf('评分要点');
              const seg = i>=0 ? t.slice(i, i+500) : '';
              return {hasTitle:i>=0, bullet:(seg.match(/•/g)||[]).length, seg:seg.slice(0,160)};
            }""")
            pok = dom["hasTitle"] and dom["bullet"] >= 1
            log(pok, f"解析面板渲染评分要点（{dom['bullet']} 条 •）：{dom['seg'][:80].strip()}")
            if not pok: return False, meta
        except Exception as e:
            log(False, f"评分要点未出现：{e}")
            return False, meta
    return True, meta

async def main():
    fails=[]
    os.makedirs(SHOT, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
        ctx = await b.new_context(viewport={"width":1280,"height":900})
        pg = await ctx.new_page()
        errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(BASE, wait_until="domcontentloaded")
        await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
        await pg.wait_for_timeout(400)

        # 数据字段：mq4(fill,score5) / nm101(calc,score8)
        for qid, exp_score in [("mq4",5),("nm101",8)]:
            m = await pg.evaluate(f"""() => {{ const q=window.STUDY_DATA.questions.find(x=>x.id==='{qid}');
              return {{score:q.score, pts:(q.scorePoints||[]).length, accept:(q.accept||[]).length}}; }}""")
            ok = m["score"]==exp_score and m["pts"]>=3 and m["accept"]>=1
            log(ok, f"{qid} 回填字段 score={m['score']}(期望{exp_score}) scorePoints={m['pts']} accept={m['accept']}")
            if not ok: fails.append(f"{qid} 字段缺失")

        # 1) mq4 正确答案（fill）+ 评分要点渲染
        ok1, m1 = await answer_one(pg, "mq4", "2", True, check_points=True)
        if not ok1: fails.append("mq4 正确判分/评分要点失败")
        await pg.screenshot(path=os.path.join(SHOT,"subjective-backfill-mq4.png"), full_page=False)

        # 2) nm101 计算：用 accept 的 ASCII 变体 x^3+x^2+x+C（弱归一化下应命中）
        ok2, m2 = await answer_one(pg, "nm101", "x^3+x^2+x+C", True, check_points=False)
        if not ok2: fails.append("nm101 accept 变体判分失败")

        # 3) mq7 错误答案反向用例（防恒真）
        ok3, m3 = await answer_one(pg, "mq7", "0", False, check_points=False)
        if not ok3: fails.append("mq7 错误答案未判错")

        log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs: fails.append("JS")
        await ctx.close(); await b.close()
    print("\n" + ("SUBJECTIVE-BACKFILL SMOKE PASSED" if not fails else "SUBJECTIVE-BACKFILL SMOKE FAILED: "+"; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
