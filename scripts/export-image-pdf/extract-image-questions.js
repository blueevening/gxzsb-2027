#!/usr/bin/env node
/*
 * 只读提取题库中含内联 SVG 图片的题目 → JSON。
 * 仅用 vm 加载题库文件做只读扫描，不修改任何题库 / app / boot / index / sw 文件。
 *
 * 用法：
 *   node extract-image-questions.js [--root <仓库根>] [--out <json路径>]
 *                                  [--files a.js,b.js] [--match <正则源>]
 * 默认：root = 脚本上级两级（仓库根）；out = 脚本目录/image-questions.json；
 *       files = 七库；match = 匹配 <svg 标签。
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return def;
}

const HERE = __dirname;
const ROOT = path.resolve(arg("root", path.join(HERE, "../..")));
const OUT = path.resolve(arg("out", path.join(HERE, "image-questions.json")));
const DEFAULT_FILES = [
  "all-bank.js", "math-bank.js", "ee-bank.js", "net-bank.js",
  "c-bank.js", "english-bank.js", "english-extra.js",
];
const FILES = arg("files", DEFAULT_FILES.join(","))
  .split(",").map((s) => s.trim()).filter(Boolean);
const MATCH = arg("match", "<svg[\\s>]");

// 顺序坑：all-bank.js 首行用 Object.assign 重置 window.STUDY_DATA.questions，必须最先加载。
const sandbox = { console };
sandbox.window = { STUDY_DATA: { questions: [] } };
vm.createContext(sandbox);

for (const f of FILES) {
  const fp = path.join(ROOT, f);
  if (!fs.existsSync(fp)) {
    console.warn("SKIP missing file:", f);
    continue;
  }
  try {
    vm.runInContext(fs.readFileSync(fp, "utf8"), sandbox, { filename: f });
  } catch (e) {
    console.error("LOAD FAIL", f, e.message);
    process.exitCode = 1;
  }
}

const QS = (sandbox.window.STUDY_DATA && sandbox.window.STUDY_DATA.questions) || [];
const re = new RegExp(MATCH, "i");
const isImage = (q) => {
  try { return re.test(JSON.stringify(q)); } catch (e) { return false; }
};
const imgs = QS.filter(isImage);

fs.writeFileSync(OUT, JSON.stringify(imgs, null, 2));

const dist = {};
imgs.forEach((q) => {
  const k = (q.subject || "?") + "/" + (q.type || "?");
  dist[k] = (dist[k] || 0) + 1;
});
console.log(`题库总题数 ${QS.length}，匹配图片题 ${imgs.length} → ${OUT} (${fs.statSync(OUT).size} bytes)`);
console.log("分布:", JSON.stringify(dist, null, 1));
