import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// 固定按 1280×800（16:10）视口只截首屏，不截长图，存到 previews/<原路径>.png。
// 进页面后不会立刻拍：先等加载完、画面连续两帧不变（稳定）再截；
// 页面还在显示“加载中/初始化中”等字样时继续等；持续动画的页面最多等到时限后按当时画面截。
const ROOT = process.cwd();
const OUT = path.join(ROOT, "previews");
const VIEWPORT = { width: 1280, height: 800 };
const MIN_WAIT_MS = 1200;      // 进页面后先给首屏一点时间
const STEP_MS = 800;           // 两次探测的间隔
const SETTLE_CAP_MS = 7000;    // 内容出现后最多再等多久；一直在动的页面到点就截
const LOADER_MAX_MS = 20000;   // 还显示“加载中”字样时最多再等多久
const LOADER_RE = /初始化中|加载中|正在加载|载入中|loading\.{0,3}|please wait/i;

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "previews" && entry.name !== "node_modules") walk(full, acc);
    } else if (/\.html?$/i.test(entry.name)) {
      const rel = path.relative(ROOT, full).split(path.sep).join("/");
      if (rel !== "index.html") acc.push(rel);
    }
  }
  return acc;
}

const pages = walk(ROOT).sort();
const expected = new Set(pages.map((p) => p + ".png"));

// 作品删掉或改名后，把对应旧预览图一起清掉
function prune(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      prune(full);
      if (!fs.readdirSync(full).length) fs.rmdirSync(full);
    } else {
      const rel = path.relative(OUT, full).split(path.sep).join("/");
      if (!expected.has(rel)) {
        fs.rmSync(full);
        console.log("删除过期预览: " + rel);
      }
    }
  }
}
prune(OUT);

// 只补缺的，已有预览图不重复截
const todo = pages.filter((p) => !fs.existsSync(path.join(OUT, p + ".png")));
console.log("作品 " + pages.length + " 个，需要截图 " + todo.length + " 个");
if (!todo.length) process.exit(0);

async function isShowingLoader(page) {
  try {
    const text = await page.evaluate(() => (document.body ? document.body.innerText || "" : "").slice(0, 4000));
    return LOADER_RE.test(text);
  } catch {
    return false;
  }
}

async function shootStable(page, out) {
  await page.goto(pathToFileURL(path.join(ROOT, out.rel)).href, { waitUntil: "load", timeout: 30000 });
  await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true)).catch(() => {});
  await page.waitForTimeout(MIN_WAIT_MS);

  let prevProbe = null;
  let contentSince = null;
  let loaderSince = null;
  for (;;) {
    if (await isShowingLoader(page)) {
      if (loaderSince === null) loaderSince = Date.now();
      if (Date.now() - loaderSince > LOADER_MAX_MS) break;
      await page.waitForTimeout(STEP_MS);
      continue;
    }
    loaderSince = null;
    if (contentSince === null) contentSince = Date.now();

    // 用小体积 JPEG 探测画面变化；两帧完全一致说明画面稳定了
    const probe = await page.screenshot({ type: "jpeg", quality: 30 });
    const settled = prevProbe !== null && probe.equals(prevProbe);
    prevProbe = probe;
    if (settled) break;
    if (Date.now() - contentSince > SETTLE_CAP_MS) break; // 一直在动：等够就按当前画面截
    await page.waitForTimeout(STEP_MS);
  }
  await page.screenshot({ path: out.path, type: "png" });
}

const browser = await chromium.launch();
try {
  for (const rel of todo) {
    const outPath = path.join(OUT, rel + ".png");
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, locale: "zh-CN" });
    const page = await context.newPage();
    try {
      await shootStable(page, { rel, path: outPath });
      console.log("已截图: " + rel);
    } catch (err) {
      console.log("截图失败（跳过）: " + rel + " -> " + err.message);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
