# 图片题专项 PDF 导出脚本（只读）

把 gxzsb-2027 题库中**含内联 SVG 图片的题目**只读提取出来，生成带封面、目录、题卡（题干/选项/答案/解析/分步/易错/标签）的 A4 打印 PDF。

> 边界：本目录脚本只通过 `vm` 只读加载题库文件并在 `scripts/export-image-pdf/dist/` 下产出中间件与 PDF，**不修改**题库数据、`app.js`、`boot.js`、`index.html`、`sw.js`、判分或做题渲染链路，属于仓库外层工具。

## 依赖

- Node.js ≥ 18（脚本仅用内置 `fs/path/vm`）
- Python 3 + Playwright（`pip install playwright`，浏览器用系统 `/usr/local/bin/chromium`）
- 中文字体（Noto Sans CJK SC，云主机一般已装）

## 一键导出

```bash
cd scripts/export-image-pdf
bash export.sh ./dist gxzsb-图片题-V5.3.2.pdf
# 可选：VERSION=5.3.2 NOTE="本次修订说明" bash export.sh ./dist out.pdf
```

产物：

- `dist/image-questions.json`：提取出的题目完整对象
- `dist/image-questions.html`：自包含打印 HTML（可直接浏览器打开/另存 PDF）
- `dist/gxzsb-图片题-V5.3.2.pdf`：最终 PDF

## 分步使用

```bash
# 1. 提取（默认扫描七库，匹配题干/任意字段中的 <svg 标签）
node extract-image-questions.js --root ../../ --out ./dist/image-questions.json

# 2. 构建 HTML（版本默认读 ../../package.json，分组按科目自动聚合）
node build-print-html.js --in ./dist/image-questions.json --out ./dist/image-questions.html \
  --title "图片题专项" --version 5.3.2 --note "封面修订说明（可选）"

# 3. 打印 PDF（A4、页码、背景色）
python3 html-to-pdf.py --html ./dist/image-questions.html --out ./dist/out.pdf
```

### 常用参数

| 脚本 | 参数 | 说明 |
| --- | --- | --- |
| extract | `--root` | 仓库根目录（默认脚本上级两级） |
| extract | `--out` | JSON 输出路径 |
| extract | `--files` | 逗号分隔的题库文件名（默认七库，`all-bank.js` 必须最先） |
| extract | `--match` | 匹配正则源（默认 `<svg[\s>]`） |
| build | `--in/--out` | 输入 JSON / 输出 HTML |
| build | `--title` | 封面标题（默认「图片题专项」） |
| build | `--version` | 封面版本号（默认读 `package.json`） |
| build | `--note` | 封面说明文字 |
| build | `--site` | 封面线上地址 |
| pdf | `--html/--out` | 输入 HTML / 输出 PDF |
| pdf | `--footer` | 页脚模板（支持 `pageNumber/totalPages`） |
| pdf | `--chromium` | Chromium 可执行路径 |

## 复现 V5.3.1 图片题 PDF

V5.3.1 交付的《gxzsb-图片题45道-题目答案解析-V5.3.1.pdf》即由本流程产出（当时脚本在 `/tmp`，现已固化到本目录）。重出时：

```bash
VERSION=5.3.1 NOTE="V5.3.1 P0 修订：子网公式显式化、重复题替换为同考点不同考法、C 语言题干补全、子网示例歧义补充" \
  bash export.sh ./dist gxzsb-图片题45道-题目答案解析-V5.3.1.pdf
```

> 注意：PDF 内容以**当前题库数据**为准；若题库后续增删图片题，题量与题目会随之变化，封面版本号请与 `package.json` / 发版版本保持一致。
