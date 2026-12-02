# 端到端冒烟（Playwright + Chromium）

本地发版前的桌面/移动浏览器验收脚本，**不进入 CI**（CI 仅跑 Node 单测与 `scripts/smoke.js`）。
脚本默认访问 `http://127.0.0.1:8194/index.html`，截图输出到 `tests/e2e/screenshots/`（已 gitignore）。

## 前置

```bash
# 1) 仓库根启动静态服务器（保持运行）
python3 -m http.server 8194 --bind 127.0.0.1

# 2) 安装 Playwright 与 Chromium（仅首次）
pip install playwright
python3 -m playwright install chromium
# 若 Chromium 不在 /usr/local/bin/chromium，可在脚本 launch 处改为本机路径，或设置环境变量 GXZSB_BASE 指向已部署站点。
```

## 运行

```bash
# 五科桌面 + 移动渲染回归（填空占位/阅读/高数上标/电工SVG/C代码/计网/移动溢出）
python3 tests/e2e/render-regression.py

# english-full 模考：空卷直接交卷（报告 0/100 + 主观待评 50 + 满分 150 + 未答 30）
python3 tests/e2e/exam-empty-smoke.py

# english-full 模考：自动答完全部客观题（词汇/阅读/填空），断言客观 100/100、未答 0
python3 tests/e2e/exam-full-correct-smoke.py

# english-full 模考：故意答错 1 道阅读子题，交卷后回看断言正确项绿、错选项红
python3 tests/e2e/exam-review-smoke.py

# english-full 模考：移动端 390 宽答题页/报告页无横向溢出
python3 tests/e2e/exam-empty-mobile.py

# 离线 SW：install 预缓存 20 个核心文件，断网新开页面仍可加载题库并进入练习
python3 tests/e2e/offline-smoke.py

# 错题间隔复习：到期错题 dueOnly 过滤、答对后遗忘曲线排期延长、薄弱强化会话
python3 tests/e2e/wrong-review-smoke.py

# 深色模式：桌面+移动注入 dark，断言 #121212/#1e1e1e 变量、body/topbar/tabbar 底色、无溢出并截图
python3 tests/e2e/dark-mode-smoke.py

# 复制反馈 toast：蓝色半透明毛玻璃（.qa-toast.is-copy），默认 toast 仍为深黑，双端截图
python3 tests/e2e/copy-toast-smoke.py

# #29 旧主观题回填：mq4 填空/nm101 计算正确判分（含 accept 变体）、评分要点渲染、错误答案判错
python3 tests/e2e/subjective-backfill-smoke.py

# #24 按钮统一规格：桌面宽屏档/统一按压规则，移动主按钮≥44、做题页≥48、q-nav 字号≥13、无溢出
python3 tests/e2e/button-spec-smoke.py

# #24 背单词沉浸底色：全屏/卡片 #121212、内层单词卡 #1e1e1e、topbar 同步，双端探针断言
python3 tests/e2e/word-immersive-smoke.py

# #24 阅读题左右分屏：桌面 grid 两列+左文 sticky，移动单列上下，点击子题事件正常、零溢出
python3 tests/e2e/reading-split-smoke.py

# #30 图片/应用题补充：电工 img-ee-06..12、计网 img-net-06..09 题干 SVG 双端真实渲染、零溢出，桌面抽样点选判对
python3 tests/e2e/img-apply-smoke.py
```

可用 `GXZSB_BASE=https://blueevening.github.io/gxzsb-2027/index.html` 指向线上站点做发版后验证。

## Node 侧回归（已并入 `npm run check` 与 CI）

- `npm run test:mathhtml`：mathHtml 占位符保护 + 数学下标/分数输出级断言（`scripts/test-mathhtml-blank.js`）。
- `npm run test:english-guard`：英语自然语言快路径全库判定回归（`scripts/test-english-guard.js`）。
- `npm run audit:exam`：english-full 组卷候选池/examExclude 只读审计（`scripts/audit-exam.js`）。

> 说明：`tests/e2e/` 脚本为本地验收资产，断言失败时进程退出码非 0；截图仅用于人工目检，不随仓库提交。
