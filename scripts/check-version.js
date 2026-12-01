/* 版本一致性校验：package.json / index.html / boot.js / sw.js 四处版本号必须一致。
 * 背景：静态资源与 SW 缓存按版本号破缓存，任一处漏升都会导致老用户命中旧题库/旧壳。
 * 用法：node scripts/check-version.js   不一致退出码 1
 */
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
function read(f) { return fs.readFileSync(path.join(root, f), "utf8"); }

const problems = [];

// 1) package.json 作为版本单一来源
let pkgV;
try {
  pkgV = JSON.parse(read("package.json")).version;
} catch (e) {
  console.error("  ERROR 读取 package.json 失败: " + e.message);
  process.exit(1);
}
if (!pkgV) problems.push("package.json 缺少 version");

// 2) index.html 内 styles.css / boot.js 的 ?v= 版本
const html = read("index.html");
const htmlVs = [...html.matchAll(/\?v=([0-9A-Za-z.\-]+)/g)].map((m) => m[1]);
if (htmlVs.length === 0) problems.push("index.html 未找到 ?v= 版本号");
htmlVs.forEach((v, i) => {
  if (v !== pkgV) problems.push(`index.html 第 ${i + 1} 处 ?v=${v} 与 package.json ${pkgV} 不一致`);
});

// 3) boot.js 内 var V
const boot = read("boot.js");
const bootM = boot.match(/var\s+V\s*=\s*"([^"]+)"/);
if (!bootM) problems.push("boot.js 未找到 var V 版本号");
else if (bootM[1] !== pkgV) problems.push(`boot.js V=${bootM[1]} 与 package.json ${pkgV} 不一致`);

// 4) sw.js 内 VERSION
const sw = read("sw.js");
const swM = sw.match(/const\s+VERSION\s*=\s*"([^"]+)"/);
if (!swM) problems.push("sw.js 未找到 VERSION 版本号");
else if (swM[1] !== pkgV) problems.push(`sw.js VERSION=${swM[1]} 与 package.json ${pkgV} 不一致`);

if (problems.length) {
  problems.forEach((p) => console.error("  ERROR " + p));
  console.error("\n版本号需在 package.json / index.html / boot.js / sw.js 四处同步后再发布。");
  process.exit(1);
}

console.log("  OK    版本号四处一致：" + pkgV);
