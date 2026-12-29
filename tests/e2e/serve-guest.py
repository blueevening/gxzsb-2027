#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""e2e 专用静态服务器：在 index.html 注入 gxzsb.guest=1，让所有冒烟脚本默认以游客进入，
绕过 V5.3.26 新增的登录墙（登录流程本身由 login-gate-smoke.py 覆盖）。

用法：
  python3 tests/e2e/serve-guest.py [端口，默认 8195]
  GXZSB_BASE=http://127.0.0.1:8195/index.html python3 tests/e2e/render-regression.py

注意：仅用于本地/CI 测试，不要部署到线上。
"""
import os
import sys
import http.server
import socketserver

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8195
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
INJECT = b'<script>try{localStorage.setItem("gxzsb.guest","1");}catch(e){}</script>'


class GuestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/" or path.endswith("/index.html"):
            try:
                with open(os.path.join(ROOT, "index.html"), "rb") as f:
                    data = f.read()
                if b"gxzsb.guest" not in data:
                    data = data.replace(b"<head>", b"<head>" + INJECT, 1)
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            except FileNotFoundError:
                pass
        super().do_GET()


socketserver.TCPServer.allow_reuse_address = True
with socketserver.TCPServer(("127.0.0.1", PORT), GuestHandler) as httpd:
    print(f"guest-mode server on http://127.0.0.1:{PORT}/index.html (root={ROOT})")
    httpd.serve_forever()
