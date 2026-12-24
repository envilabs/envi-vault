// Makes every icon file from the drawings in this folder: node brand/render.mjs
import { copyFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { chromium } = createRequire(join(root, "web/package.json"))("@playwright/test");
const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage();

async function draw(name, size, file) {
  const svg = readFileSync(join(import.meta.dirname, `${name}.svg`), "utf8");
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg}`);
  await page.screenshot({ path: join(root, "web/public", file), omitBackground: true });
}

for (const size of [192, 512]) await draw("app-icon", size, `icon-${size}.png`);
// Phones cut their own corners, so these fill the whole square.
await draw("app-icon-full", 512, "icon-full-512.png");
await draw("app-icon-full", 180, "icon-180.png");
copyFileSync(join(import.meta.dirname, "small-icon.svg"), join(root, "web/public/icon.svg"));
await browser.close();
