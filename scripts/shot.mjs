// npm run shots — pictures of every screen with made-up data, phone and
// desktop, light and dark. Saved in scripts/ (git-ignored).
//   node scripts/shot.mjs [outdir] [views] [modes]
//   node scripts/shot.mjs /tmp/out goals,log dark-390,light-1320
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { CHROME } from './browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, 'scripts'));
const views = (process.argv[3] || 'dashboard,goals,log,trends,settings').split(',');
const modes = (process.argv[4] || 'light-390,dark-390,light-1320').split(',');
const NOW = '2027-01-19';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

const day = (n) => { const d = new Date(`${NOW}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function sample() {
  let i = 0;
  const id = () => `id${i++}`;
  const db = { version: 1, rev: 1, settings: {}, shifts: [], incomes: [], expenses: [], plans: [], trips: [], savings: [], deposits: [], milestones: [] };
  const tags = ['Local', 'Rapid', 'Express', 'Rapid Express'];
  for (let n = -120; n <= 0; n++) {
    if (n % 3 === 0 || n % 7 === 2) {
      const platform = n % 5 === 0 ? 'doordash' : n % 11 === 0 ? 'other' : 'flex';
      const flex = platform === 'flex';
      const hours = 2.5 + ((n * -7) % 4) * 0.5;
      const s = { id: id(), platform, date: day(n), hours, gross: Math.round(hours * 26.5), tips: flex ? 0 : 14, jobs: flex ? 22 : 9, miles: 30 + (-n % 20), startTime: '08:00', endTime: `${String(8 + Math.floor(hours)).padStart(2, '0')}:${hours % 1 ? '30' : '00'}`, scheduledHours: flex ? hours + 0.5 : 0, tag: flex ? tags[-n % 4] : '', mpg: 0, notes: '', createdAt: day(n) };
      db.shifts.push(s);
      db.expenses.push({ id: id(), date: day(n), category: 'Fuel', amount: 5 + (-n % 6), note: 'Auto', platform, linkedShiftId: s.id, createdAt: day(n) });
    }
    if (n % 14 === -3) db.incomes.push({ id: id(), date: day(n), source: n % 28 === -3 ? 'Studio work' : 'Print shop', payType: 'flat', amount: 480, note: '', createdAt: day(n) });
  }
  for (const n of [1, 2, 4]) db.plans.push({ id: id(), date: day(n), platform: 'flex', startTime: '09:00', endTime: '12:30', hours: 3.5, estimate: 92.75, createdAt: day(0) });
  db.plans.push({ id: id(), date: day(6), platform: 'income', source: 'Studio work', estimate: 300, createdAt: day(0) });
  db.savings.push({ id: 's1', name: 'Big goal', target: 12000, by: '2027-08-20', createdAt: '1' }, { id: 's2', name: 'Rainy day', target: 3000, by: '', createdAt: '2' });
  db.deposits.push({ id: 'd1', goalId: 's1', date: day(-10), amount: 1450, createdAt: '1' }, { id: 'd2', goalId: 's2', date: day(-5), amount: 600, createdAt: '2' });
  [['2027-01-15', 'Portfolio sent', 'Work', true], ['2027-01-22', 'Book the photographer', 'Work'], ['2027-02-24', 'Half marathon', 'Personal'], ['2027-03-15', 'Taxes filed', 'Money'], ['2027-06-01', 'New site live', 'Work']]
    .forEach(([date, title, group, done], k) => db.milestones.push({ id: `m${k}`, date, title, group, done: !!done, doneOn: done ? date : '', createdAt: '1' }));
  return db;
}

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(root, p);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: CHROME });
for (const mode of modes) {
  const [colorScheme, w] = mode.split('-');
  const phone = Number(w) < 700;
  const ctx = await browser.newContext({ viewport: { width: Number(w), height: phone ? 844 : 900 }, colorScheme, deviceScaleFactor: 2, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(`${NOW}T07:40:00`));
  await page.addInitScript((d) => { if (!localStorage.getItem('gigtracker.v1')) localStorage.setItem('gigtracker.v1', JSON.stringify(d)); }, sample());
  for (const v of views) {
    await page.goto(`${base}/#${v}`);
    await page.reload();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(out, `${mode}-${v}.png`), fullPage: true });
  }
  await ctx.close();
}
await browser.close();
server.close();
console.log(`saved ${modes.length * views.length} pictures in ${out}`);
