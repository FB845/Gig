// Render the logo (icons/summit.svg, glyph icons/glyph.svg) to every PNG the app
// and the Raycast extension need, with the pre-installed Chromium.
//   node scripts/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { CHROME } from './browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logo = fs.readFileSync(path.join(root, 'icons/summit.svg'), 'utf8');
const glyph = fs.readFileSync(path.join(root, 'icons/glyph.svg'), 'utf8');

// file, pixels, corner rounding (0 is square and full bleed), and content scale:
// maskable icons keep the mark in the middle 80%.
const JOBS = [
  ['icons/summit-512.png', 512, 0.2237, 1],
  ['icons/summit-192.png', 192, 0.2237, 1],
  ['icons/summit-maskable-512.png', 512, 0, 0.8],
  ['icons/summit-maskable-192.png', 192, 0, 0.8],
  ['icons/summit-180.png', 180, 0, 1],
  ['icons/summit-32.png', 32, 0.18, 1],
  ['raycast/assets/icon.png', 512, 0.2237, 1],
];

const browser = await chromium.launch({ executablePath: CHROME });
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [out, size, radius, safe] of JOBS) {
  let svg = logo.replace('<svg ', `<svg width="${size}" height="${size}" `);
  if (safe !== 1) svg = svg.replace('<g class="mark">', `<g class="mark" transform="translate(${256 * (1 - safe)} ${256 * (1 - safe)}) scale(${safe})">`);
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px;border-radius:${radius * size}px;overflow:hidden">${svg}</div></body></html>`);
  await page.screenshot({ path: path.join(root, out), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  console.log('wrote', out);
}
// Menu-bar glyph for Raycast: black (light menu bar) and white (dark), @2x.
for (const [out, color] of [['raycast/assets/menubar-icon.png', '#000'], ['raycast/assets/menubar-icon@dark.png', '#fff']]) {
  const size = 36;
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent;color:${color}">${glyph.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: path.join(root, out), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  console.log('wrote', out);
}
await browser.close();
