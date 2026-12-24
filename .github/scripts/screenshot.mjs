import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// 宽度固定 1280、至少 800 高（16:10 首屏）；页面比一屏长时整页截取，不裁掉下半截内容。
// 存到 previews/<原路径>.png
const ROOT = process.cwd();
const OUT = path.join(ROOT, "previews");
const VIEWPORT = { width: 1280, height: 800 };
const WAIT_MS = 2200;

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

const browser = await chromium.launch();
try {
  for (const rel of todo) {
    const out = path.join(OUT, rel + ".png");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, locale: "zh-CN" });
    const page = await context.newPage();
    try {
      await page.goto(pathToFileURL(path.join(ROOT, rel)).href, { waitUntil: "load", timeout: 30000 });
      await page.waitForTimeout(WAIT_MS);
      await page.screenshot({ path: out, type: "png", fullPage: true });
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
