#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.3.5 公式分批专练 · 做题结果页「练下一批」闭环冒烟：
# 桌面1280 + 移动390 + 深色；断言：
#  1) 精准多批会话做完一批 -> 报告页出现主按钮，文案指向第2批；
#  2) 点击 -> 进入第2批做题页（标题/题数/与首批零重复）；
#  3) 末批后再点 -> 循环回第1批（不跳空、不越界）；
#  4) 普通练习（非公式专练）报告页不显示该按钮；
#  5) 移动390 报告页按钮可点、无横向溢出；深色下按钮可见；全程无 pageerror。
# 说明：练习模式允许不作答直接逐题「下一题/完成」进入报告（nextQ 不强制提交），
#       因此用连点推进，规避单选/填空/阅读题型差异，稳定覆盖报告页挂载逻辑。
import asyncio, os, sys, time
from playwright.async_api import async_playwright

BASE = os.environ.get("GXZSB_BASE", "http://127.0.0.1:8194/index.html")
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "screenshots")
os.makedirs(SHOT, exist_ok=True)
fails = []

def log(ok, m):
    print(("  PASS " if ok else "  FAIL ") + m)

def check(cond, m):
    log(cond, m)
    if not cond:
        fails.append(m)

async def open_formula(pg):
    url = BASE.split("#")[0] + "?cb=" + str(int(time.time() * 1000)) + "#/formula"
    await pg.goto(url, wait_until="domcontentloaded", timeout=60000)
    await pg.wait_for_function(
        "()=>window.STUDY_DATA&&window.STUDY_DATA.questions&&window.STUDY_DATA.questions.length>=2400",
        timeout=60000)
    await pg.wait_for_selector(".formula-page .f-item", timeout=30000)
    await pg.wait_for_timeout(400)

async def session_state(pg):
    return await pg.evaluate(
        "()=>{const s=window.__debug.state;return {route:s.route,n:s.session?s.session.q.length:0,"
        "title:s.session?s.session.title:'',fb:s.session?s.session.formulaBatch||null:null};}")

async def find_big_formula(pg, min_total=61):
    # 优先 >=61（>=4 批），便于覆盖末批循环；否则退而求其次 >20（>=2 批）
    return await pg.evaluate("""(minTotal)=>{
      const c=window.__debug.formulaLinks();
      let fallback=null;
      for(const [k,v] of c.entries()){
        if(v.count>=minTotal) return {subj:k.split('::')[0],name:k.split('::').slice(1).join('::'),total:v.count};
        if(!fallback && v.count>20) fallback={subj:k.split('::')[0],name:k.split('::').slice(1).join('::'),total:v.count};
      }
      return fallback;
    }""", min_total)

async def click_formula_btn(pg, subj, name):
    await pg.evaluate("""(a)=>{
      const b=[...document.querySelectorAll('button[data-act=formula-practice]')].find(
        x=>x.getAttribute('data-subj')===a.subj&&x.getAttribute('data-name')===a.name);
      if(b) b.click();
    }""", {"subj": subj, "name": name})

async def finish_to_report(pg, max_steps=40):
    # 逐题点「下一题/完成」直到 route=report；不要求作答
    for _ in range(max_steps):
        route = await pg.evaluate("()=>window.__debug.state.route")
        if route == "report":
            await pg.wait_for_selector(".card .stat-grid", timeout=10000)
            await pg.wait_for_timeout(200)
            return True
        btn = pg.locator('.q-actions [data-act="next"]')
        if await btn.count() and await btn.first.is_visible():
            await btn.first.click()
        await pg.wait_for_timeout(160)
    return await pg.evaluate("()=>window.__debug.state.route==='report'")

async def report_next_btn(pg):
    return await pg.evaluate("""()=>{
      const b=document.querySelector('button[data-act=formula-next-batch]');
      if(!b) return null;
      return {label:b.textContent.trim(),subj:b.getAttribute('data-subj'),name:b.getAttribute('data-name')};
    }""")

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(
            executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])

        # ================= 桌面 1280 =================
        ctx = await b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
        pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await open_formula(pg)

        big = await find_big_formula(pg, 61)
        check(big is not None and big["total"] > 20, f"找到多批公式用于下一批闭环 {big}")
        if not big:
            await ctx.close(); await b.close(); sys.exit(1)

        subj, name, total = big["subj"], big["name"], big["total"]
        total_batches = (total + 19) // 20

        # 干净起步：清掉该公式批次记忆，从第1批开始
        await pg.evaluate("""(a)=>{
          try{const k='gxzsb.formulaBatch.v1';const o=JSON.parse(localStorage.getItem(k)||'{}');
          delete o[a.subj+'::'+a.name];localStorage.setItem(k,JSON.stringify(o));}catch(e){}
        }""", {"subj": subj, "name": name})
        await open_formula(pg)
        await click_formula_btn(pg, subj, name)
        await pg.wait_for_timeout(800)
        s1 = await session_state(pg)
        check(s1["route"] == "practice" and "第1/" in s1["title"] and s1["fb"] and s1["fb"]["totalBatches"] == total_batches,
              f"首批进入做题页并挂外层标记 {s1['title']} fb={s1['fb']}")
        ids1 = await pg.evaluate("()=>window.__debug.state.session.q.map(q=>q.id)")
        check(len(ids1) == min(20, total), f"首批题数 {len(ids1)}=={min(20,total)}")

        # 连点到报告页
        ok_report = await finish_to_report(pg)
        check(ok_report, "首批做完进入练习报告页")
        btn1 = await report_next_btn(pg)
        check(btn1 is not None and "第2/" in btn1["label"] and btn1["subj"] == subj and btn1["name"] == name,
              f"报告页显示「练下一批·第2批」主按钮 {btn1}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-nextbatch-desktop-report.png"))

        # 点击 -> 第2批
        await pg.locator('button[data-act="formula-next-batch"]').first.click()
        await pg.wait_for_timeout(800)
        s2 = await session_state(pg)
        ids2 = await pg.evaluate("()=>window.__debug.state.session.q.map(q=>q.id)")
        overlap = len(set(ids1) & set(ids2))
        exp2 = min(20, max(0, total - 20))
        check(s2["route"] == "practice" and "第2/" in s2["title"] and len(ids2) == exp2 and overlap == 0,
              f"点下一批进入第2批 {len(ids2)}题 与首批零重复 overlap={overlap} {s2['title']}")

        # 末批循环：直接把批次记忆拨到最后一批 index（totalBatches-1），重做该批到报告，
        # 报告页按钮应显示「再练一轮·第1批」，点击回到第1批。
        await pg.evaluate("""(a)=>{
          const k='gxzsb.formulaBatch.v1';const o=JSON.parse(localStorage.getItem(k)||'{}');
          o[a.subj+'::'+a.name]=a.lastIdx;localStorage.setItem(k,JSON.stringify(o));
        }""", {"subj": subj, "name": name, "lastIdx": total_batches - 1})
        await open_formula(pg)
        await click_formula_btn(pg, subj, name)  # 公式卡按钮 data-batch=lastIdx
        await pg.wait_for_timeout(800)
        sLast = await session_state(pg)
        check("第" + str(total_batches) + "/" in sLast["title"], f"拨到末批后进入第{total_batches}批 {sLast['title']}")
        await finish_to_report(pg)
        btnLast = await report_next_btn(pg)
        check(btnLast is not None and ("第1/" in btnLast["label"] or "再练一轮" in btnLast["label"]),
              f"末批报告页按钮指向循环第1批 {btnLast}")
        await pg.locator('button[data-act="formula-next-batch"]').first.click()
        await pg.wait_for_timeout(800)
        sLoop = await session_state(pg)
        check(sLoop["route"] == "practice" and "第1/" in sLoop["title"],
              f"末批后点下一批循环回第1批 {sLoop['title']}")

        # 普通练习（非公式专练）报告页不显示按钮：用 __debug 构造一个普通会话并渲染报告 HTML
        no_btn = await pg.evaluate("""()=>{
          const d=window.__debug;
          const ids=d.Q.slice(0,3).map(q=>q.id);
          d.startSession({ids:ids,title:'普通练习·回归'});
          // startSession 会 go('practice')；直接切到报告视图读取 HTML（不依赖真实做完）
          d.state.route='report'; d.render();
          return !document.querySelector('button[data-act=formula-next-batch]');
        }""")
        check(no_btn, "普通练习报告页不渲染「练下一批」按钮")

        # 模考报告（s.exam 存在但无 formulaBatch）也不显示
        exam_no_btn = await pg.evaluate("""()=>{
          const d=window.__debug;
          const ids=d.Q.slice(0,3).map(q=>q.id);
          d.startSession({ids:ids,title:'模考·回归',exam:{planId:'math-full',scoreOf:{},sectionOf:{},plan:{sections:[]}}});
          d.state.route='report'; d.render();
          return !document.querySelector('button[data-act=formula-next-batch]');
        }""")
        check(exam_no_btn, "模考报告页不渲染「练下一批」按钮")

        check(not errs, f"桌面无 pageerror（{errs[:2]}）")
        await ctx.close()

        # ================= 移动 390 =================
        ctx = await b.new_context(viewport={"width": 390, "height": 844},
                                  is_mobile=True, has_touch=True, device_scale_factor=2)
        pg = await ctx.new_page()
        merrs = []
        pg.on("pageerror", lambda e: merrs.append(str(e)))
        await open_formula(pg)
        mbig = await find_big_formula(pg, 21)
        check(mbig is not None, f"移动找到多批公式 {mbig}")
        if mbig:
            msubj, mname = mbig["subj"], mbig["name"]
            await pg.evaluate("""(a)=>{
              try{const k='gxzsb.formulaBatch.v1';const o=JSON.parse(localStorage.getItem(k)||'{}');
              delete o[a.subj+'::'+a.name];localStorage.setItem(k,JSON.stringify(o));}catch(e){}
            }""", {"subj": msubj, "name": mname})
            await open_formula(pg)
            await click_formula_btn(pg, msubj, mname)
            await pg.wait_for_timeout(800)
            await finish_to_report(pg)
            mbtn = await report_next_btn(pg)
            check(mbtn is not None and "第2/" in mbtn["label"], f"移动报告页显示下一批按钮 {mbtn}")
            overflow = await pg.evaluate("()=>document.documentElement.scrollWidth-window.innerWidth")
            check(overflow <= 1, f"移动报告页无横向溢出（{overflow}px）")
            await pg.screenshot(path=os.path.join(SHOT, "formula-nextbatch-mobile-report.png"))
            # 真实点击一次，确认移动可进入第2批
            await pg.locator('button[data-act="formula-next-batch"]').first.click()
            await pg.wait_for_timeout(800)
            ms2 = await session_state(pg)
            check(ms2["route"] == "practice" and "第2/" in ms2["title"], f"移动点击进入第2批 {ms2['title']}")
        check(not merrs, f"移动无 pageerror（{merrs[:2]}）")
        await ctx.close()

        # ================= 深色 =================
        ctx = await b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
        pg = await ctx.new_page()
        derrs = []
        pg.on("pageerror", lambda e: derrs.append(str(e)))
        await open_formula(pg)
        dbig = await find_big_formula(pg, 21)
        if dbig:
            await pg.evaluate("""(a)=>{
              try{const k='gxzsb.formulaBatch.v1';const o=JSON.parse(localStorage.getItem(k)||'{}');
              delete o[a.subj+'::'+a.name];localStorage.setItem(k,JSON.stringify(o));}catch(e){}
            }""", {"subj": dbig["subj"], "name": dbig["name"]})
            await open_formula(pg)
            await click_formula_btn(pg, dbig["subj"], dbig["name"])
            await pg.wait_for_timeout(800)
            await finish_to_report(pg)
            await pg.evaluate("()=>document.documentElement.setAttribute('data-theme','dark')")
            await pg.wait_for_timeout(300)
            dvis = await pg.evaluate("""()=>{
              const b=document.querySelector('button[data-act=formula-next-batch]');
              if(!b) return null;
              const cs=getComputedStyle(b);
              const r=b.getBoundingClientRect();
              return {visible:r.width>0&&r.height>0,bg:cs.backgroundColor,color:cs.color,
                      inView:r.top>=0&&r.bottom<=window.innerHeight+200};
            }""")
            check(dvis is not None and dvis["visible"], f"深色报告页下一批按钮可见 {dvis}")
            await pg.screenshot(path=os.path.join(SHOT, "formula-nextbatch-dark-report.png"))
        check(not derrs, f"深色无 pageerror（{derrs[:2]}）")
        await ctx.close()

        await b.close()

    print("\n==== formula-next-batch-smoke RESULT ====")
    if fails:
        print("FAIL:", fails)
        sys.exit(1)
    print("FORMULA NEXT-BATCH SMOKE PASSED")

asyncio.run(main())
