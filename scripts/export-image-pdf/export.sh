#!/usr/bin/env bash
# 一键只读导出图片题专项 PDF：提取 JSON → 构建打印 HTML → Chromium 打印 PDF。
# 不修改题库 / app / boot / index / sw 任何链路文件。
#
# 用法：
#   bash export.sh [输出目录] [PDF文件名]
# 例：
#   bash export.sh ./dist gxzsb-图片题-V5.3.2.pdf
# 可选环境变量：
#   VERSION=5.3.2   覆盖封面版本号（默认读 package.json）
#   NOTE="..."       覆盖封面修订说明
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT_DIR="${1:-$HERE/dist}"
PDF_NAME="${2:-gxzsb-image-questions.pdf}"
mkdir -p "$OUT_DIR"

JSON="$OUT_DIR/image-questions.json"
HTML="$OUT_DIR/image-questions.html"
PDF="$OUT_DIR/$PDF_NAME"

echo "[1/3] 只读提取图片题 → $JSON"
node "$HERE/extract-image-questions.js" --root "$ROOT" --out "$JSON"

echo "[2/3] 构建自包含打印 HTML → $HTML"
BUILD_ARGS=(--in "$JSON" --out "$HTML" --root "$ROOT")
[ -n "${VERSION:-}" ] && BUILD_ARGS+=(--version "$VERSION")
[ -n "${NOTE:-}" ] && BUILD_ARGS+=(--note "$NOTE")
node "$HERE/build-print-html.js" "${BUILD_ARGS[@]}"

echo "[3/3] Chromium 打印 A4 PDF → $PDF"
python3 "$HERE/html-to-pdf.py" --html "$HTML" --out "$PDF"

echo "DONE: $PDF"
