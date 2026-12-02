#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把自包含打印 HTML 用 Chromium 打印为 A4 PDF（带页码）。只读 HTML，不触碰应用代码。

用法：
  python3 html-to-pdf.py --html <in.html> --out <out.pdf> [--footer <页脚文案>] [--chromium <path>]
"""
import argparse
import asyncio
import os
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--html", default=os.path.join(HERE, "image-questions.html"))
    ap.add_argument("--out", required=True)
    ap.add_argument("--footer", default="gxzsb-2027 图片题专项 · 第 <span class='pageNumber'></span> / <span class='totalPages'></span> 页")
    ap.add_argument("--chromium", default="/usr/local/bin/chromium")
    args = ap.parse_args()

    html_url = "file://" + os.path.abspath(args.html)
    async with async_playwright() as p:
        b = await p.chromium.launch(
            executable_path=args.chromium,
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        ctx = await b.new_context()
        pg = await ctx.new_page()
        await pg.goto(html_url, wait_until="load", timeout=60000)
        await pg.evaluate("()=>document.fonts.ready")
        await pg.wait_for_timeout(400)
        n_card = await pg.evaluate("()=>document.querySelectorAll('.q-card').length")
        n_svg = await pg.evaluate("()=>document.querySelectorAll('.q-stem svg').length")
        print("cards:", n_card, "svgs:", n_svg)
        await pg.pdf(
            path=args.out, format="A4", print_background=True,
            margin={"top": "15mm", "bottom": "18mm", "left": "14mm", "right": "14mm"},
            display_header_footer=True,
            header_template="<div></div>",
            footer_template=(
                '<div style="font-size:8pt;width:100%;text-align:center;color:#94a3b8;'
                'font-family:&quot;Noto Sans CJK SC&quot;,sans-serif;">' + args.footer + "</div>"))
        await b.close()
    print("PDF:", args.out, os.path.getsize(args.out), "bytes")


asyncio.run(main())
