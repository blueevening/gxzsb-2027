/* gxzsb sw v2.11.1 — 双缓存策略：静态资源按版本缓存(秒开、版本更新自动换)，index.html 网络优先拿最新版 */
const VERSION = "5.3.21";
const CACHE = "gxzsb-appshell-" + VERSION;   // 版本化：只存 index.html
const STATIC = "gxzsb-static-" + VERSION;    // 版本化：题库/JS/CSS，版本一变自动清旧

// 安装即预缓存核心题库/数据与入口（与 app.js OFFLINE_FILES 保持同步；不带 ?v=，
// 运行时静态匹配用 ignoreSearch 命中）。逐个容错：单个 404/失败不阻断 SW 安装。
const PRECACHE = [
  "./index.html", "./styles.css", "./app.js", "./boot.js",
  "./math-bank.js", "./english-bank.js", "./ee-bank.js", "./c-bank.js", "./net-bank.js",
  "./wordbook.js", "./formula-book.js", "./learn-book-2027.js", "./english-extra.js",
  "./exam-plans-v2.js", "./kp-detail.js", "./syllabus.js", "./all-bank.js",
  "./all-learn.js", "./syllabus-sample.js", "./sb-config.js"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(STATIC).then((cache) =>
      Promise.allSettled(PRECACHE.map((u) => cache.add(u)))
    ).then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((k) => {
          // 清掉所有旧版本缓存（appshell + static），只保留当前版本
          if (k === CACHE || k === STATIC) return null;
          if (k.indexOf("gxzsb-appshell-") === 0) return caches.delete(k);
          if (k.indexOf("gxzsb-static-") === 0) return caches.delete(k);
          return null;
        })
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // supabase 等第三方不缓存

  // 页面导航(index.html)：网络优先，拿最新版本号引用；离线回退缓存
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put("./index.html", copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  // 静态资源(JS/CSS/题库/图片)：缓存优先，秒开
  // URL 带 ?v=版本号，app.js/styles.css 版本一变 URL 就变，自动下新版；
  // 题库文件 URL 不变，永远命中缓存，版本更新不再重下 4.4M。
  // ignoreSearch:true 让 install 预缓存的无 query 键也能命中带 ?v= 的运行时请求；
  // STATIC 缓存桶按 VERSION 分名，activate 已清旧桶，同桶内忽略 query 不会串版本。
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(STATIC).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
    })
  );
});
