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

## 登录墙与游客态（V5.3.26 起）

未登录且未主动免登时，站点先显示登录页；点「免登录进入，先逛逛」后写入
`gxzsb.guest=1`，之后刷新/直达内页都不再弹登录，登录入口在「我的」页。

- 登录流程本身用 `login-gate-smoke.py` 验证（干净 localStorage，默认连 8194）。
- 其余冒烟脚本默认假设已进入应用。可用游客态服务器在注入 `gxzsb.guest=1` 的同时提供静态文件：

```bash
python3 tests/e2e/serve-guest.py 8195
GXZSB_BASE=http://127.0.0.1:8195/index.html python3 tests/e2e/render-regression.py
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

# 登录墙：新用户先到登录页、免登后不再弹、我的页游客登录入口（桌面+移动截图）
python3 tests/e2e/login-gate-smoke.py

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

# #30 图片/应用题补充 + #36 旧 SVG 题补覆盖：电工 img-ee-06..12、计网 img-net-01..09 题干 SVG 双端真实渲染（含 SVG 命名空间断言）、零溢出，桌面抽样点选判对（img-ee-06 / img-net-01 / img-net-02 / img-net-07）
python3 tests/e2e/img-apply-smoke.py

# P1 normAns 判分归一：mf25 数学填空 Unicode 上标/小写与 ASCII 幂等价写法判对、错误常数判错（防恒真），桌面+移动双端零溢出
python3 tests/e2e/math-normans-smoke.py

# P1② 数学模考交卷（全对路径）：math-full 23 题（single10+fill4+calc7+apply2），普通 fill 走 matchAns 自动判对、calc/apply 占位待自评不进错题本，客观 70/70、主观 80 分、错题/未答 0
python3 tests/e2e/math-exam-fill-smoke.py

# P1② 数学模考交卷（答错路径）：fill 填非空错误值 -> results=false 且 record 进错题本，客观仅 single 50/70、报告「4 错题（含未答 0）」，主观题零污染
python3 tests/e2e/math-exam-fill-wrong-smoke.py

# P1② 组卷结构：math-full 23/150、ee/c/net-special 各 27/100（fill×10 单空）、major-combined 81/300，题型/分值/fill 形态精确断言（守护 fill 不再被 q.blanks 防御条件误伤）
python3 tests/e2e/exam-plan-sections-smoke.py

# P1②-b 模考回看自评：calc/apply 交卷回看显示「待自评」+参考答案+自评按钮（不再误显回答正确），self-ok/self-bad 改判与错题本纠正、切题不串，桌面+移动零溢出
python3 tests/e2e/math-exam-subj-review-smoke.py

# P2 解析去重：nm101 等 steps 与评分要点重复时隐藏「⚡ 分步速览」（保留评分要点/完整解析），无 scorePoints 的单选题分步讲解原样保留，桌面+移动零溢出
python3 tests/e2e/explain-steps-dedup-smoke.py

# P2 <360px 窄屏走查：320/360 两档遍历首页/tabbar/题库/单词/我的/模考入口/做题+解析/320空卷报告，断言零横向溢出、tabbar 无遮挡可点、底部按钮不被 fixed 底栏盖住、无 JS 错误（纯走查资产，当前无需改 CSS）
python3 tests/e2e/narrow-screen-smoke.py

# P3 填空 accept 白名单数据修复（#37）：mf16/mr15/mf10 练习模式真实 submitQ→matchAns，修正后正确变体（ASCII/Unicode 上标、带括号标准式、0.5x² 宽松等价）判对，旧错误嵌套白名单（x^(frac{4}{4})、(frac{2x}{1})+x^2）与错误常数判错，桌面+移动零溢出；纯函数层另见 scripts/smoke.js [6.6]
python3 tests/e2e/math-accept-smoke.py

# P0 今日30题空态阻断修复（#38）+ P1 筛选跨科目残留/清空UX（#39）+ P2 每日选题均衡（#40）：
#  全新会话点今日30题→练习恰好30题/五科覆盖≥4/无空态；预置当天失效 gxzsb.daily30 缓存（旧 id 被替换）→自动重建30有效题；
#  英语选「阅读填空」后回题库进高等数学→题型筛选自动清洗（ftype=[]、当前筛选全部·共459题、顺序练习459题）；桌面+移动零溢出。
#  选题纯函数 buildDailyIds（科目权重配额 8/8/5/5/4 + 科内题型轮转 + 日期种子同日稳定/跨日不同）另见 scripts/smoke.js [6.7]
python3 tests/e2e/daily-smoke.py

# V5.2.0 模考路径优化（#42/#43/#44/#45/#46/#47）：
#  首页删除内嵌「考纲套卷」区块（六宫格「模拟考」入口保留）；独立模考列表分 公共基础课/专业基础课/综合模拟 三组、8 张卷卡显示真实题量/时长/分值与历史最佳，未完成草稿显示「继续考试」；
#  考前确认页展示卷结构与统一标准时长（V5.2.4 起取消 标准/紧凑/不限时 档位，不再写 gxzsb.examDur）；暂停真正冻结（pausedRemainMs + end=null），列表/考前页可继续并重新起算截止时间；标准档开考 end-start≈标准时长（高数 120 分钟）。桌面+移动零溢出、无 JS 错误。
#  纯函数 buildExamPlan/examPlanQuestionCount/examPlanAnswerCount 另见 scripts/smoke.js [6.8]
python3 tests/e2e/exam-path-smoke.py

# V5.2.0 随机组卷 + 历史答卷保留（exam-random-history-smoke.py）：
#  两个独立会话开同一套 math-full，题集不完全相同（修复 pickBalanced 丢弃 shuffle 返回值导致每次组卷固定的 P1）；
#  全真卷 full-combined 端到端 144 题/600 分/标准 540 分钟，专业三科各 27 题均匀；
#  空卷交卷→模考列表出现「历史」→刷新后从 gxzsb.his3 恢复→历史列表 .hist-card→「查看解析」进入回看。桌面+移动双端。
python3 tests/e2e/exam-random-history-smoke.py
```

可用 `GXZSB_BASE=https://blueevening.github.io/gxzsb-2027/index.html` 指向线上站点做发版后验证。

## 线上发版后复验（默认打 GitHub Pages，含弱网重试）

```bash
# V5.3.7 #28 词汇模考策略：冷启动基线 / 高正确率 relax 组卷 / 移动深色 #1e1e1e / 无 pageerror
npm run verify:online:vocab
# 等价于：python3 tests/e2e/online-vocab-exam-policy-smoke.py
# 改打本地：GXZSB_BASE=http://127.0.0.1:8194/index.html python3 tests/e2e/online-vocab-exam-policy-smoke.py
```

该脚本默认访问线上站点（180s 等待 + 3 次重试），用于合并部署后确认线上行为；它不进入 CI（CI 无浏览器）。

## Node 侧回归（已并入 `npm run check` 与 CI）

- `npm run test:mathhtml`：mathHtml 占位符保护 + 数学下标/分数输出级断言（`scripts/test-mathhtml-blank.js`）。
- `npm run test:english-guard`：英语自然语言快路径全库判定回归（`scripts/test-english-guard.js`）。
- `npm run audit:exam`：english-full 组卷候选池/examExclude 只读审计（`scripts/audit-exam.js`）。

> 说明：`tests/e2e/` 脚本为本地验收资产，断言失败时进程退出码非 0；截图仅用于人工目检，不随仓库提交。
