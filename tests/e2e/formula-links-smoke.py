#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# V5.3.3 公式速查 ↔ 题库关联 冒烟（V5.3.2 精准关联 + V5.3.3 分批精练/真实总数）：
# 桌面1280 + 移动390 + 深色；断言公式卡片/关联徽章/引擎缓存、展开预览、单题跳转、
# 精准组卷、无关联兜底不跳空页、只看有题、五科切换、无横向溢出、无 pageerror；截图供目检。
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
        "()=>{const s=window.__debug.state;return {route:s.route,n:s.session?s.session.q.length:0,title:s.session?s.session.title:''};}")

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(
            executable_path="/usr/local/bin/chromium",
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])

        # ---------- 桌面 ----------
        ctx = await b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
        pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await open_formula(pg)

        stat = await pg.evaluate("""()=>({
          items:document.querySelectorAll('#fList .f-item').length,
          on:document.querySelectorAll('.f-link-badge.is-on').length,
          off:document.querySelectorAll('.f-link-badge.is-off').length,
          overflow:document.documentElement.scrollWidth-window.innerWidth
        })""")
        check(stat["items"] >= 40, f"桌面公式卡片渲染 {stat['items']} 张")
        check(stat["on"] >= 30, f"精准关联徽章 {stat['on']} 个")
        check(stat["overflow"] <= 1, f"桌面无横向溢出（{stat['overflow']}px）")

        cache = await pg.evaluate("()=>{const c=window.__debug.formulaLinks();return {size:c.size};}")
        check(cache["size"] >= 150, f"关联引擎缓存 {cache['size']} 条公式")

        # 展开预览
        await pg.locator(".f-link-badge.is-on").first.click()
        await pg.wait_for_timeout(250)
        prev = await pg.evaluate("""()=>{
          const card=document.querySelector('.f-link-badge.is-on').closest('.f-card');
          const pv=card.querySelector('.f-link-preview');
          return {hidden:pv.classList.contains('hidden'), minis:card.querySelectorAll('.f-q-mini').length};
        }""")
        check((not prev["hidden"]) and prev["minis"] >= 1, f"展开关联题目预览 {prev}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-desktop-preview.png"))

        # 预览单题跳转
        await pg.locator(".f-q-mini").first.click()
        await pg.wait_for_timeout(700)
        j = await session_state(pg)
        check(j["route"] == "practice" and j["n"] == 1 and "公式关联题" in j["title"], f"预览单题跳转 {j}")

        # 精准组卷
        await open_formula(pg)
        await pg.locator(".f-item .f-link-badge.is-on").first.evaluate(
            "el=>el.closest('.f-card').querySelector('button[data-act=formula-practice]').click()")
        await pg.wait_for_timeout(800)
        p5 = await session_state(pg)
        check(p5["route"] == "practice" and p5["n"] > 0 and "公式专练" in p5["title"], f"精准组卷跳转 {p5}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-desktop-practice.png"))

        # ---- V5.3.3 分批精练：真实总数 / 首批次批零重复 / 小公式不分批 ----
        await open_formula(pg)  # 上一步精准组卷停在做题页，先回公式页再找批次按钮
        async def find_formula_btn(min_t, max_t=None):
            return await pg.evaluate("""(args)=>{
              const c=window.__debug.formulaLinks();
              for(const b of document.querySelectorAll('button[data-act=formula-practice]')){
                const v=c.get(b.getAttribute('data-subj')+'::'+b.getAttribute('data-name'));
                if(!v) continue;
                if(v.count>=args[0] && (args[1]==null || v.count<=args[1])){
                  const card=b.closest('.f-card');
                  const badge=card?card.querySelector('.f-link-badge b'):null;
                  return {subj:b.getAttribute('data-subj'),name:b.getAttribute('data-name'),total:v.count,
                          label:b.textContent.trim(),batch:b.getAttribute('data-batch'),
                          badge:badge?badge.textContent.trim():null};
                }
              }
              return null;
            }""", [min_t, max_t])

        async def click_formula_btn(subj, name):
            await pg.evaluate("""(a)=>{
              const b=[...document.querySelectorAll('button[data-act=formula-practice]')].find(
                x=>x.getAttribute('data-subj')===a.subj&&x.getAttribute('data-name')===a.name);
              if(b) b.click();
            }""", {"subj": subj, "name": name})

        big = await pg.evaluate("""()=>{
          const c=window.__debug.formulaLinks();
          for(const [k,v] of c.entries()){ if(v.count>20) return {key:k,total:v.count}; }
          return null;
        }""")
        check(big is not None, f"引擎保留全量关联（存在>20道公式，示例 {big}）")

        bigbtn = await find_formula_btn(21)
        check(bigbtn is not None and bigbtn["label"].startswith("练相关题 · 第1/") and bigbtn["batch"] == "0",
              f"大公式首批按钮显示批次 {bigbtn}")
        if bigbtn:
            check(bigbtn["badge"] == str(bigbtn["total"]),
                  f"徽章显示真实总数 {bigbtn['badge']}=={bigbtn['total']}")
            await click_formula_btn(bigbtn["subj"], bigbtn["name"])
            await pg.wait_for_timeout(800)
            b1 = await session_state(pg)
            ids1 = await pg.evaluate("()=>window.__debug.state.session.q.map(q=>q.id)")
            exp1 = min(20, bigbtn["total"])
            check(b1["route"] == "practice" and b1["n"] == exp1 and "第1/" in b1["title"] and "公式专练" in b1["title"],
                  f"首批组卷 {exp1} 题带批次 {b1}")
            # 不刷新返回公式页，验证批次记忆（state.formulaBatch 仅内存）
            await pg.evaluate("()=>{window.location.hash='#/formula';}")
            await pg.wait_for_selector(".formula-page .f-item", timeout=15000)
            await pg.wait_for_timeout(450)
            btn2 = await pg.evaluate("""(a)=>{
              const b=[...document.querySelectorAll('button[data-act=formula-practice]')].find(
                x=>x.getAttribute('data-subj')===a.subj&&x.getAttribute('data-name')===a.name);
              return b?{label:b.textContent.trim(),batch:b.getAttribute('data-batch')}:null;
            }""", {"subj": bigbtn["subj"], "name": bigbtn["name"]})
            check(btn2 is not None and "第2/" in btn2["label"] and btn2["batch"] == "1",
                  f"返回公式页后按钮记忆到第2批 {btn2}")
            await click_formula_btn(bigbtn["subj"], bigbtn["name"])
            await pg.wait_for_timeout(800)
            b2 = await session_state(pg)
            ids2 = await pg.evaluate("()=>window.__debug.state.session.q.map(q=>q.id)")
            overlap = len(set(ids1) & set(ids2))
            exp2 = min(20, max(0, bigbtn["total"] - 20))
            check(b2["route"] == "practice" and b2["n"] == exp2 and "第2/" in b2["title"] and overlap == 0,
                  f"第二批 {exp2} 题、与首批零重复 overlap={overlap} {b2}")
            await pg.screenshot(path=os.path.join(SHOT, "formula-desktop-batch2.png"))

        # ---- V5.3.4 批次进度 localStorage 持久化（刷新恢复 / 越界回0 / 非法JSON降级）----
        async def read_formula_btn(subj, name):
            return await pg.evaluate("""(a)=>{
              const b=[...document.querySelectorAll('button[data-act=formula-practice]')].find(
                x=>x.getAttribute('data-subj')===a.subj&&x.getAttribute('data-name')===a.name);
              return b?{label:b.textContent.trim(),batch:b.getAttribute('data-batch')}:null;
            }""", {"subj": subj, "name": name})

        async def read_batch_ls(subj, name, key):
            return await pg.evaluate("""(a)=>{
              try{const o=JSON.parse(localStorage.getItem(a.k)||'{}');return o[a.subj+'::'+a.name];}
              catch(e){return 'ERR';}
            }""", {"k": key, "subj": subj, "name": name})

        await open_formula(pg)  # 上一步第二批停在做题页，先回公式页再查找按钮
        pbig = await find_formula_btn(61)  # 至少4批，保证“第3批”恢复断言有效
        if pbig:
            ls_key = "gxzsb.formulaBatch.v1"
            await pg.evaluate("(k)=>localStorage.removeItem(k)", ls_key)
            await open_formula(pg)  # 干净加载，state 从空 LS 起步
            await click_formula_btn(pbig["subj"], pbig["name"])
            await pg.wait_for_timeout(800)
            pb1 = await session_state(pg)
            check(pb1["route"] == "practice" and "第1/" in pb1["title"], f"持久化用例首批 {pb1}")
            ls1 = await read_batch_ls(pbig["subj"], pbig["name"], ls_key)
            check(ls1 == 1, f"首批成功写入批次 LS=1（实际 {ls1}）")
            # 不刷新返回公式页，点第2批（内存记忆），成功后 LS=2
            await pg.evaluate("()=>{window.location.hash='#/formula';}")
            await pg.wait_for_selector(".formula-page .f-item", timeout=15000)
            await pg.wait_for_timeout(450)
            await click_formula_btn(pbig["subj"], pbig["name"])
            await pg.wait_for_timeout(800)
            pb2 = await session_state(pg)
            check(pb2["route"] == "practice" and "第2/" in pb2["title"], f"持久化用例第二批 {pb2}")
            ls2 = await read_batch_ls(pbig["subj"], pbig["name"], ls_key)
            check(ls2 == 2, f"第二批成功写入批次 LS=2（实际 {ls2}）")
            # 整页重新加载（模拟刷新/重开），应从 LS 恢复到第3批
            await open_formula(pg)
            btn3 = await read_formula_btn(pbig["subj"], pbig["name"])
            check(btn3 is not None and "第3/" in btn3["label"] and btn3["batch"] == "2",
                  f"刷新后从 LS 恢复到第3批 {btn3}")
            await pg.screenshot(path=os.path.join(SHOT, "formula-desktop-persist.png"))
            # 越界值（题量减少/旧脏数据）→ 安全回第1批
            await pg.evaluate("""(a)=>{const o={};o[a.subj+'::'+a.name]=999;localStorage.setItem(a.k,JSON.stringify(o));}""",
                             {"k": ls_key, "subj": pbig["subj"], "name": pbig["name"]})
            await open_formula(pg)
            btnBad = await read_formula_btn(pbig["subj"], pbig["name"])
            check(btnBad is not None and "第1/" in btnBad["label"] and btnBad["batch"] == "0",
                  f"越界批次值安全回第1批 {btnBad}")
            # 非法 JSON → 降级空存储，按钮正常渲染、不崩
            await pg.evaluate("(k)=>localStorage.setItem(k,'not-json')", ls_key)
            await open_formula(pg)
            btnDirty = await read_formula_btn(pbig["subj"], pbig["name"])
            check(btnDirty is not None and bool(btnDirty["label"]) and "第1/" in btnDirty["label"],
                  f"非法 LS 降级内存且按钮正常 {btnDirty}")
            await pg.evaluate("(k)=>localStorage.removeItem(k)", ls_key)
        else:
            log(True, "当前高数 tab 无 >=61 道公式，跳过持久化刷新断言")

        # 小公式（1~20 道）不分批：按钮无批次、标题无“批”、题数=总数
        await open_formula(pg)
        small = await find_formula_btn(1, 20)
        if small:
            check("第" not in small["label"] and small["batch"] == "0", f"小公式按钮不分批 {small}")
            await click_formula_btn(small["subj"], small["name"])
            await pg.wait_for_timeout(800)
            bs = await session_state(pg)
            check(bs["route"] == "practice" and bs["n"] == small["total"] and "公式专练" in bs["title"] and "批" not in bs["title"],
                  f"小公式单批组卷 {bs}")
        else:
            log(True, "当前高数 tab 无 1~20 道小公式，跳过不分批断言")

        # 无关联兜底（绝不跳空页）
        await open_formula(pg)
        off_count = await pg.locator(".f-link-badge.is-off").count()
        if off_count > 0:
            await pg.locator(".f-link-badge.is-off").first.evaluate(
                "el=>el.closest('.f-card').querySelector('button[data-act=formula-practice]').click()")
            await pg.wait_for_timeout(800)
            p6 = await session_state(pg)
            check(p6["route"] == "practice" and p6["n"] > 0, f"无精准关联走兜底组卷不跳空页 {p6}")
        else:
            log(True, "当前无 off 卡片（全部有关联），跳过兜底断言")

        # 只看有题
        await open_formula(pg)
        await pg.click(".f-only-chip")
        await pg.wait_for_timeout(250)
        only = await pg.evaluate("""()=>{
          const vis=[...document.querySelectorAll('#fList .f-item')].filter(c=>c.style.display!=='none');
          const bad=vis.filter(c=>{const r=c.querySelector('.f-link-row');return !r||r.getAttribute('data-has-link')!=='1';});
          return {visible:vis.length, bad:bad.length, active:document.querySelector('.f-only-chip').classList.contains('is-active')};
        }""")
        check(only["visible"] > 0 and only["bad"] == 0 and only["active"], f"只看有题过滤 {only}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-desktop-only.png"))
        await pg.click(".f-only-chip")

        # 五科切换
        for seg, sub in [("public", "高等数学"), ("public", "英语"),
                         ("major", "电工电子技术基础"), ("major", "C语言程序设计"),
                         ("major", "计算机网络基础")]:
            await open_formula(pg)
            await pg.click(f'button[data-act="fgroup"][data-v="{seg}"]')
            await pg.wait_for_timeout(250)
            await pg.click(f'button[data-act="ftab"][data-v="{sub}"]')
            await pg.wait_for_timeout(500)
            s = await pg.evaluate("""()=>({
              items:document.querySelectorAll('#fList .f-item').length,
              on:document.querySelectorAll('.f-link-badge.is-on').length
            })""")
            check(s["items"] >= 20 and s["on"] >= 20, f"{sub} 公式 {s['items']} 张 / 关联 {s['on']} 个")

        check(not errs, f"桌面无 pageerror（{errs[:2]}）")
        await ctx.close()

        # ---------- 移动 390 ----------
        ctx = await b.new_context(viewport={"width": 390, "height": 844},
                                  is_mobile=True, has_touch=True, device_scale_factor=2)
        pg = await ctx.new_page()
        merrs = []
        pg.on("pageerror", lambda e: merrs.append(str(e)))
        await open_formula(pg)
        m = await pg.evaluate("""()=>({
          items:document.querySelectorAll('#fList .f-item').length,
          on:document.querySelectorAll('.f-link-badge.is-on').length,
          overflow:document.documentElement.scrollWidth-window.innerWidth
        })""")
        check(m["items"] >= 40 and m["on"] >= 30 and m["overflow"] <= 1, f"移动390渲染无溢出 {m}")
        await pg.screenshot(path=os.path.join(SHOT, "formula-mobile.png"))
        mb = await pg.evaluate("""()=>{const b=document.querySelector('button[data-act=formula-practice]');return b?{label:b.textContent.trim(),batch:b.getAttribute('data-batch')}:null;}""")
        check(mb is not None and bool(mb["label"]), f"移动公式主按钮渲染 {mb}")
        if m["on"] > 0:
            await pg.locator(".f-link-badge.is-on").first.click()
            await pg.wait_for_timeout(250)
            await pg.screenshot(path=os.path.join(SHOT, "formula-mobile-preview.png"))
        check(not merrs, f"移动无 pageerror（{merrs[:2]}）")
        await ctx.close()

        # ---------- 深色 ----------
        ctx = await b.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2)
        pg = await ctx.new_page()
        await open_formula(pg)
        await pg.evaluate("()=>document.documentElement.setAttribute('data-theme','dark')")
        await pg.wait_for_timeout(300)
        d = await pg.evaluate("""()=>{
          const c=document.querySelector('.f-card');
          const m=getComputedStyle(c).backgroundColor.match(/\\d+/g);
          return {theme:document.documentElement.getAttribute('data-theme'), cardBg:getComputedStyle(c).backgroundColor,
            dark:m&&+m[0]===30&&+m[1]===30&&+m[2]===30};
        }""")
        check(d["theme"] == "dark" and d["dark"], f"深色公式卡片为 #1e1e1e（{d['cardBg']}）")
        await pg.screenshot(path=os.path.join(SHOT, "formula-dark.png"))
        await ctx.close()

        await b.close()

    print("\n==== formula-links-smoke RESULT ====")
    if fails:
        print("FAIL:", fails)
        sys.exit(1)
    print("FORMULA LINKS SMOKE PASSED")

asyncio.run(main())
