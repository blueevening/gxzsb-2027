#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# #27 错题间隔复习/薄弱定向 端到端冒烟（本地 wip）：
# 注入 1 道到期错题 + 1 道未到期错题，验证 dueOnly 只取到期；作答正确后 record 排期延长；
# 再验证 mode=weak 薄弱强化会话可启动；无 JS 错误。
import asyncio, os, sys
from playwright.async_api import async_playwright
BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
def log(ok, m): print(("  PASS " if ok else "  FAIL ") + m)

async def main():
    fails=[]
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"])
        ctx = await b.new_context(viewport={"width":1280,"height":900})
        pg = await ctx.new_page()
        errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(BASE, wait_until="domcontentloaded")
        await pg.wait_for_function("() => window.__debug && window.STUDY_DATA && window.STUDY_DATA.questions && window.STUDY_DATA.questions.length>=2391", timeout=60000)
        await pg.wait_for_timeout(400)

        # 取两道英语 single 题（一道到期、一道未到期）
        ids = await pg.evaluate("""() => {
          const Q = window.STUDY_DATA.questions.filter(q=>q.subject==='英语'&&q.type==='single'&&q.options&&q.options.length>=3);
          return [Q[0].id, Q[1].id];
        }""")
        print("  选用题:", ids)
        await pg.evaluate("""([dueId, futureId]) => {
          const s = window.__debug.state;
          const now = Date.now();
          s.wrong = s.wrong || {};
          s.wrong[dueId] = {n:1, rs:0, last:now-86400000, due:now-1000, reason:'x', mastered:false};
          s.wrong[futureId] = {n:1, rs:0, last:now, due:now+86400000, reason:'x', mastered:false};
          s.attempts = s.attempts || [];
        }""", ids)

        # 1) dueOnly 会话只含到期题
        await pg.evaluate("()=>window.__debug.startSession({dueOnly:true, onlyWrong:true, limit:15, title:'到期错题'})")
        await pg.wait_for_timeout(500)
        due = await pg.evaluate("""() => {
          const s = window.__debug.state.session;
          return {n:s.q.length, ids:s.q.map(q=>q.id), title:s.title};
        }""")
        print("  到期会话:", due)
        log(due["n"] == 1 and due["ids"][0] == ids[0], "dueOnly 仅取到期错题（未到期被排除）")
        if not (due["n"] == 1 and due["ids"][0] == ids[0]): fails.append("dueOnly 过滤错误")

        # 2) 作答正确（点正确选项）并提交，验证 record 后排期延长（due 变为未来）
        answered = await pg.evaluate("""() => {
          const s = window.__debug.state.session; const q = s.q[s.i];
          const ans = String(q.answer);
          const btns = [...document.querySelectorAll('.practice-wrap [data-act="pick"]')].filter(x=>!(x.getAttribute('data-opt')||'').startsWith('sq'));
          const t = btns.find(x=>x.dataset.opt===ans) || btns.find(x=>x.getAttribute('data-opt')===ans);
          if (t) t.click();
          return {clicked: !!t, ans};
        }""")
        await pg.wait_for_timeout(300)
        # 练习模式选完可能自动 submitQ（practiceMode 默认 test？显式设 test 后手动提交）
        await pg.evaluate("()=>{ if(window.__debug&&window.__debug.state) window.__debug.state.practiceMode='test'; }")
        try:
            await pg.click('[data-act="submit"]', timeout=3000)
        except Exception:
            await pg.evaluate("()=>{ const b=document.querySelector('[data-act=\"submit\"]'); if(b) b.click(); }")
        await pg.wait_for_timeout(600)
        after = await pg.evaluate(f"""() => {{
          const w = window.__debug.state.wrong['{ids[0]}'];
          return w ? {{rs:w.rs, due:w.due, now:Date.now(), mastered:!!w.mastered}} : null;
        }}""")
        print("  答对后错题状态:", after)
        log(after is not None and after["rs"] >= 1 and after["due"] > after["now"], "答对后连对计数+1、复习间隔延长到未来")
        if not (after and after["rs"] >= 1 and after["due"] > after["now"]): fails.append("答对排期未更新")

        # 3) 薄弱强化会话（mode=weak）可启动（先造一条错误 attempt 让 weakPoints 有数据）
        await pg.evaluate("""(id) => {
          const s = window.__debug.state;
          const q = window.STUDY_DATA.questions.find(x=>x.id===id);
          s.attempts = s.attempts || [];
          for (let i=0;i<3;i++) s.attempts.push({questionId:id, correct:false, at:Date.now()-i*1000, point:q.knowledgePoint, subject:q.subject, chapter:q.chapter});
        }""", ids[0])
        await pg.evaluate("()=>window.__debug.startSession({mode:'weak', limit:12, title:'薄弱强化'})")
        await pg.wait_for_timeout(500)
        weak = await pg.evaluate("""() => { const s=window.__debug.state.session; return {n:s.q.length, title:s.title}; }""")
        print("  薄弱强化会话:", weak)
        log(weak["n"] > 0 and weak["title"] == "薄弱强化", "mode=weak 薄弱强化会话正常启动")
        if not (weak["n"] > 0): fails.append("薄弱强化会话为空")

        log(not errs, "无严重 JS 错误" + (f"：{errs[:3]}" if errs else ""))
        if errs: fails.append("JS")
        await ctx.close(); await b.close()
    print("\n" + ("WRONG-REVIEW SMOKE PASSED" if not fails else "WRONG-REVIEW SMOKE FAILED: "+"; ".join(fails)))
    sys.exit(1 if fails else 0)

asyncio.run(main())
