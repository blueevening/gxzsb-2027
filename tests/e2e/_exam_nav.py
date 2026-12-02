#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""V5.2.0 模考新路径共享开考 helper。

V5.2.0 起首页内嵌「考纲套卷」区块已删除，模考统一走：
  首页/底部导航 [data-nav=mock] → 独立模考列表 .exam-card-v2
  → 卡片 [data-act=exam-start] → 考前确认页 .exam-start-card
  → 考前页 [data-act=exam] 正式开考 → .practice-wrap + session.exam

旧冒烟脚本原先直接点首页 [data-act=exam][data-plan=...]，统一改用本 helper。
幂等：已在考试中直接返回；已在考前页则跳过列表导航。
"""
import json


async def _click_visible(pg, sel):
    await pg.evaluate(f"""() => {{
      const els = [...document.querySelectorAll({json.dumps(sel)})];
      const v = els.find(e => e.offsetParent !== null) || els[0];
      if (v) v.click();
    }}""")


async def start_exam(pg, plan_id, timeout=30000):
    # 已在某场考试中：幂等返回
    in_exam = await pg.evaluate(
        "() => !!(window.__debug && window.__debug.state.session && "
        "window.__debug.state.session.exam && window.__debug.state.session.q && "
        "window.__debug.state.session.q.length)")
    if in_exam:
        return

    # 不在考前确认页时，先进入独立模考列表并点对应卷的「开始」
    if not await pg.query_selector(".exam-start-card"):
        await _click_visible(pg, "[data-nav=mock]")
        await pg.wait_for_selector(".exam-card-v2", timeout=15000)
        await pg.wait_for_timeout(200)
        await _click_visible(pg, f'[data-act="exam-start"][data-plan="{plan_id}"]')
        await pg.wait_for_selector(".exam-start-card", timeout=15000)
        await pg.wait_for_timeout(200)

    # 考前确认页 → 正式开考（默认标准时长；如需紧凑/不限时，调用方先点 [data-min] chip）
    await _click_visible(pg, f'[data-act="exam"][data-plan="{plan_id}"]')
    await pg.wait_for_selector(".practice-wrap", timeout=timeout)
    await pg.wait_for_function(
        "() => window.__debug.state.session && window.__debug.state.session.exam && "
        "window.__debug.state.session.q.length > 0",
        timeout=20000)
    await pg.wait_for_timeout(300)
