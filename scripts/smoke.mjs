// Headless smoke test: serve the app, drive the UI, assert core behavior.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { CHROME } from './browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(root, p);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('nf'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const fails = [];
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) fails.push(msg); };

await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const base = `http://localhost:${port}`;

// The Anthropic SDK is loaded from jsdelivr; go through the agent proxy when
// there is one (localhost stays direct), or point ANTHROPIC_SDK_FILE at a local
// ES-module bundle of it where jsdelivr can't be reached. The Anthropic API itself is mocked.
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined;
const browser = await chromium.launch({ executablePath: CHROME, proxy });
// Never touch the real Firebase project from tests: the SDK "fails to load"
// (as when offline), which the app handles. scripts/sync-test.mjs covers sync.
const newCtx = async (viewport) => {
  const c = await browser.newContext({ viewport });
  if (process.env.ANTHROPIC_SDK_FILE) await c.route(/^https:\/\/cdn\.jsdelivr\.net\//, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: fs.readFileSync(process.env.ANTHROPIC_SDK_FILE, 'utf8') }));
  await c.route(/^https:\/\/www\.gstatic\.com\/firebasejs\//, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: 'throw new Error("no Firebase in smoke test")' }));
  return c;
};
const page = await newCtx({ width: 390, height: 800 }).then((c) => c.newPage());
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

try {
  console.log('\n1) Load app');
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  ok(await page.title() === 'Summit' && await page.locator('#screen-title').innerText() === 'Home', 'app title and screen title render');
  ok(await page.locator('#view-dashboard.active').count() === 1, 'Home is the default view');
  ok(await page.locator('#update-banner.hidden').count() === 1, 'update banner present and hidden by default');

  console.log('\n2) Log a shift via the form');
  await page.locator('.tab[data-view=log]').click();
  await page.locator('#shift-platform .chip[data-val=doordash]').click();
  await page.fill('#shift-form [name=date]', '2026-07-06');
  await page.fill('#shift-form [name=hoursH]', '4');
  await page.fill('#shift-form [name=gross]', '40');
  await page.fill('#shift-form [name=tips]', '20');
  await page.fill('#shift-form [name=jobs]', '12');
  await page.fill('#shift-form [name=miles]', '30');
  // MPG-based auto fuel: 30 mi ÷ 25 mpg × $3.50/gal (default) = $4.20
  await page.fill('#shift-form [name=mpg]', '25');
  const live = await page.locator('#shift-live').innerText();
  ok(/\$15\.00/.test(live), 'live $/hr = $15.00 (60/4)');
  ok(/fuel/i.test(live) && /\$4\.20/.test(live), 'live fuel estimate = $4.20 (30/25 × $3.50)');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(150);
  ok((await page.locator('#log-list .record').count()) === 1, 'shift appears in list');

  console.log('\n3) MPG auto-created a linked fuel expense');
  await page.locator('#log-segmented .seg[data-log=expense]').click();
  await page.waitForTimeout(100);
  const expText = await page.locator('#log-list').innerText();
  ok(/fuel/i.test(expText) && /\$4\.20/.test(expText), 'auto Fuel expense of $4.20 exists');

  console.log('\n4) Home money cards reflect the data');
  await page.locator('.tab[data-view=dashboard]').click();
  await page.locator('#period-pills .seg[data-period=all]').click();
  await page.waitForTimeout(100);
  const kpi = await page.locator('#money-card').innerText() + await page.locator('#gig-card').innerText();
  ok(/\$56\b/.test(kpi), 'net income = $56 (60 income - $4.20 fuel, rounded)');
  ok(/\$4\b/.test(kpi), 'expenses out = $4 ($4.20 auto fuel, rounded)');
  ok(/\$15\.00/.test(kpi), '$/hour = $15.00');
  ok((await page.locator('#chart-earnings svg .bar').count()) >= 1, 'earnings chart drew bars');
  ok(/DoorDash/.test(await page.locator('#chart-source').innerText()), 'income by source lists DoorDash');

  console.log('\n7) Persistence across reload');
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(200);
  await page.locator('.tab[data-view=log]').click();
  ok((await page.locator('#log-list .record').count()) === 1, 'shift persisted after reload');

  console.log('\n8) Trends render without error');
  await page.locator('.tab[data-view=trends]').click();
  await page.waitForTimeout(150);
  ok((await page.locator('#view-trends svg').count()) >= 2, 'trend charts rendered');

  console.log('\n10) Tax set-aside math (store.summarize)');
  const tax = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    // income 1000, expenses 100, miles 300 @ 0.70 = 210 deduction (> expenses)
    const shifts = [{ platform: 'flex', date: '2026-07-01', gross: 800, tips: 200, hours: 40, miles: 300, jobs: 100 }];
    const exp = [{ date: '2026-07-01', amount: 100 }];
    return s.summarize(shifts, exp, { mileageRate: 0.70, taxRate: 0.25 });
  });
  ok(Math.abs(tax.mileageDeduction - 210) < 0.01, 'mileage deduction = 300×0.70 = $210');
  ok(Math.abs(tax.taxableEstimate - 790) < 0.01, 'taxable = 1000 - max(100,210) = $790');
  ok(Math.abs(tax.taxSetAside - 197.5) < 0.01, 'set-aside = 790×0.25 = $197.50');
  ok(Math.abs(tax.takeHomeAfterTax - (900 - 197.5)) < 0.01, 'take-home = net(900) - tax(197.5)');

  console.log('\n11) Past drives stay readable, nothing records new ones');
  await page.locator('.tab[data-view=log]').click();
  ok(!(await page.locator('#log-segmented .seg[data-log=trip]').isVisible()), 'no "Past drives" tab without any drives');
  await page.evaluate(async () => { (await import('./js/store.js')).applyRecords([{ col: 'trips', id: 't1', data: { date: '2026-07-06', miles: 12.4, durationMs: 1800000 } }]); });
  await page.locator('#log-segmented .seg[data-log=trip]').click();
  ok(/12\.4 miles/.test(await page.locator('#log-list').innerText()), 'an earlier drive still shows under Past drives');
  ok(await page.locator('#drive-cta, #offer-pay, #bh-grid, #view-import').count() === 0, 'drive tracking, worth it, best hours and import are gone');
  await page.locator('.tab[data-view=dashboard]').click();
  ok(/Set aside for tax/.test(await page.locator('#money-card').innerText()), 'tax set-aside shows on Home');

  console.log('\n12) Flex block presets + tags + actual-vs-scheduled %');
  await page.evaluate(async () => { (await import('./js/store.js')).clearAll(); });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(200);
  await page.locator('.tab[data-view=log]').click();
  ok((await page.locator('#flex-block-field:not(.hidden)').count()) === 1, 'Flex block field visible for Flex (default)');
  await page.locator('#shift-blockpreset .chip[data-val="3"]').click();
  ok((await page.locator('#shift-form [name=hoursH]').inputValue()) === '3' && (await page.locator('#shift-form [name=hoursM]').inputValue()) === '0', 'actual time prefilled to 3h 0m from block');
  await page.fill('#shift-form [name=hoursH]', '2'); // finished a 3:00 block at 2h20m
  await page.fill('#shift-form [name=hoursM]', '20');
  await page.locator('#shift-tag .chip[data-val="Rapid Express"]').click();
  await page.fill('#shift-form [name=date]', '2026-07-07');
  await page.fill('#shift-form [name=gross]', '66');
  await page.locator('#shift-form [name=gross]').dispatchEvent('input');
  ok(/78%/.test(await page.locator('#shift-live').innerText()), 'live "Block time" = 78% (2h20m / 3h, not rounded)');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(150);
  const fx = await page.evaluate(async () => (await import('./js/store.js')).getShifts()[0]);
  ok(fx.scheduledHours === 3 && Math.abs(fx.hours - 2 - 20 / 60) < 0.001, 'saved scheduled=3, actual=2h20m (2.333h, minute-precise)');
  ok(fx.tag === 'Rapid Express', 'saved tag = Rapid Express');
  ok(/Rapid Express/.test(await page.locator('#log-list').innerText()) && /78%\)/.test(await page.locator('#log-list').innerText()), 'shift row shows its block type and 78%');

  await page.locator('#shift-platform .chip[data-val="doordash"]').click();
  ok((await page.locator('#flex-block-field.hidden').count()) === 1, 'Flex fields hidden for DoorDash');

  await page.locator('.tab[data-view=dashboard]').click();
  await page.locator('#period-pills .seg[data-period=all]').click();
  await page.waitForTimeout(150);
  ok((await page.locator('#gig-card #flex-eff-card').count()) === 1, 'Flex efficiency card shown on dashboard');
  ok(/78%/.test(await page.locator('#flex-eff-card').innerText()), 'efficiency card shows 78%');

  const eff = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    return s.summarize([
      { platform: 'flex', date: '2026-07-01', scheduledHours: 3, hours: 2.25, gross: 60, tips: 0 },
      { platform: 'flex', date: '2026-07-02', scheduledHours: 2, hours: 2, gross: 40, tips: 0 },
    ], [], { mileageRate: 0.70, taxRate: 0.25 });
  });
  ok(Math.abs(eff.actualVsScheduledPct - 85) < 0.01, 'summarize actual-vs-scheduled = 85% ((2.25+2)/(3+2))');

  console.log('\n13) Flex pay by block type (Trends breakdown)');
  const byTag = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    return s.flexByTag([
      { platform: 'flex', date: '2026-07-01', tag: 'Rapid Express', scheduledHours: 2, hours: 1.5, gross: 44, tips: 6 },
      { platform: 'flex', date: '2026-07-02', tag: 'Local', scheduledHours: 3, hours: 3, gross: 45, tips: 3 },
      { platform: 'doordash', date: '2026-07-03', tag: '', gross: 30, tips: 10, hours: 2 },
    ]);
  });
  ok(byTag.length === 2, 'flexByTag returns 2 tagged groups (ignores DoorDash/untagged)');
  ok(byTag[0].tag === 'Local', 'groups ordered by FLEX_TAGS (Local first)');
  const rapid = byTag.find((t) => t.tag === 'Rapid Express');
  ok(Math.abs(rapid.perHour - 50 / 1.5) < 0.01, 'Rapid Express $/hr = 50/1.5 = 33.33');
  ok(Math.abs(rapid.effPct - 75) < 0.01, 'Rapid Express block time = 1.5/2 = 75%');
  await page.locator('.tab[data-view=trends]').click();
  await page.waitForTimeout(150);
  ok((await page.locator('#flex-tag-card:not(.hidden)').count()) === 1, 'Flex-by-block-type card visible in Trends');
  ok((await page.locator('#flex-tag-list .hb-track i').count()) >= 1, 'block-type $/hr bars drawn');
  ok(/Rapid Express/.test(await page.locator('#flex-tag-list').innerText()), 'block-type list shows Rapid Express');

  console.log('\n14) Home totals match the records for every range');
  await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    s.addShift({ platform: 'flex', date: s.todayISO(), gross: 100, tips: 20, hours: 4, jobs: 10, miles: 30 });
    s.addIncome({ date: s.todayISO(), source: 'Studio', amount: 300 });
    const d = new Date(); d.setDate(d.getDate() - 100);
    s.addShift({ platform: 'doordash', date: s.isoDate(d), gross: 80, tips: 10, hours: 3, jobs: 8, miles: 20 });
  });
  await page.locator('.tab[data-view=dashboard]').click();
  for (const period of ['week', 'month', 'year', 'all']) {
    await page.locator(`#period-pills .seg[data-period=${period}]`).click();
    const r = await page.evaluate(async (p) => {
      const s = await import('./js/store.js');
      const { from, to } = s.rangeFor(p);
      const income = s.inRange(s.getShifts(), from, to).reduce((a, x) => a + s.shiftIncome(x), 0) + s.inRange(s.getIncomes(), from, to).reduce((a, x) => a + x.amount, 0);
      return { income, shown: [...document.querySelectorAll('#money-card .stat')].find((x) => x.querySelector('dt').textContent === 'In').querySelector('dd').textContent };
    }, period);
    ok(r.shown === '$' + r.income.toLocaleString(), `${period}: In ${r.shown} is every dollar logged`);
  }

  console.log('\n15b) MPG auto fuel-cost logic (store)');
  const fuel = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    // default settings: mpg 25, fuelPrice $3.50
    const perShiftMpg = s.fuelCostFor({ miles: 30, mpg: 25 });      // 30/25 × 3.50 = 4.20
    const defaultMpg = s.fuelCostFor({ miles: 50 });                // 50/25 × 3.50 = 7.00
    const noMiles = s.fuelCostFor({ miles: 0, mpg: 25 });           // 0
    s.updateSettings({ fuelPrice: 4.00, mpg: 20 });
    const afterSettings = s.fuelCostFor({ miles: 40 });             // 40/20 × 4.00 = 8.00
    s.updateSettings({ fuelPrice: 3.50, mpg: 25 });                 // restore
    // updateShift should recompute the single linked fuel expense
    const shift = s.addShift({ platform: 'flex', date: '2026-10-01', gross: 100, hours: 2, miles: 30, mpg: 25 });
    const fuel1 = s.getExpenses().filter((e) => e.category === 'Fuel' && e.linkedShiftId === shift.id);
    s.updateShift(shift.id, { miles: 60 });
    const fuel2 = s.getExpenses().filter((e) => e.category === 'Fuel' && e.linkedShiftId === shift.id);
    return { perShiftMpg, defaultMpg, noMiles, afterSettings,
      f1: fuel1.length, f1amt: fuel1[0] ? fuel1[0].amount : null,
      f2: fuel2.length, f2amt: fuel2[0] ? fuel2[0].amount : null };
  });
  ok(Math.abs(fuel.perShiftMpg - 4.20) < 0.001, 'per-shift MPG: 30/25 × $3.50 = $4.20');
  ok(Math.abs(fuel.defaultMpg - 7.00) < 0.001, 'default MPG: 50/25 × $3.50 = $7.00');
  ok(fuel.noMiles === 0, 'no miles → $0 fuel');
  ok(Math.abs(fuel.afterSettings - 8.00) < 0.001, 'editable price/MPG: 40/20 × $4.00 = $8.00');
  ok(fuel.f1 === 1 && Math.abs(fuel.f1amt - 4.20) < 0.001, 'addShift auto-created one $4.20 fuel expense');
  ok(fuel.f2 === 1 && Math.abs(fuel.f2amt - 8.40) < 0.001, 'updateShift recomputed to one $8.40 fuel expense (60/25 × $3.50)');

  console.log('\n15c) Weekly $1,000 and monthly $4,300 goals');
  const wk = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    // 2027-01-20 is a Wednesday; its week (Monday start) is Jan 18 to 24.
    s.clearAll();
    s.addIncome({ date: '2027-01-18', source: 'X', amount: 1050 });
    const met = s.weeklyGoalStats('2027-01-20');
    s.clearAll();
    s.addIncome({ date: '2027-01-18', source: 'X', amount: 400 });
    const notMet = s.weeklyGoalStats('2027-01-20');
    const month = s.monthlyGoalStats('2027-01-20');
    s.clearAll();
    return { met, notMet, month, feb: s.monthlyGoalStats('2027-02-10') };
  });
  ok(wk.met.goal === 1000 && wk.met.carryIn === 0, 'weekly goal is $1,000');
  ok(wk.met.start === '2027-01-18' && wk.met.end === '2027-01-24', 'week runs Mon 1/18 to Sun 1/24');
  ok(wk.met.daysElapsed === 3 && wk.met.daysLeft === 4, 'Wednesday is day 3, 4 days left');
  ok(wk.met.met && wk.met.daysOff === 4, 'goal met early leaves 4 days off');
  ok(!wk.notMet.met && wk.notMet.remaining === 600, '$600 still to go when it isn\'t met');
  ok(!('perDayNeeded' in wk.notMet), 'no daily target anywhere in the goal');
  ok(wk.month.goal === 4300 && wk.month.totalDays === 31 && wk.month.remaining === 3900 && wk.feb.goal === 4300, 'monthly goal is $4,300 whatever the length of the month');

  console.log('\n15d) Days off roll over, goals can change, earlier income stays out');
  const ro = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    const inc = (date, amount) => s.addIncome({ date, source: 'X', amount });
    s.clearAll();
    inc('2027-01-18', 1000); inc('2027-01-20', 400); // met Monday, then worked an earned day off
    const wThis = s.weeklyGoalStats('2027-01-20'), wNext = s.weeklyGoalStats('2027-01-26');
    s.clearAll(); inc('2027-01-18', 1800);
    const over = s.weeklyGoalStats('2027-01-26');
    s.clearAll(); inc('2027-01-18', 1000); inc('2027-01-19', 1300);
    const big = s.weeklyGoalStats('2027-01-26'), after = s.weeklyGoalStats('2027-02-02');
    s.clearAll(); inc('2027-01-10', 4300); inc('2027-01-15', 300);
    const jan = s.monthlyGoalStats('2027-01-20'), feb = s.monthlyGoalStats('2027-02-02');
    // Two big months before the goals began must not wipe out January's.
    s.clearAll(); inc('2026-11-02', 9000); inc('2026-11-20', 9000); inc('2026-12-02', 9000); inc('2026-12-20', 9000);
    const clean = s.monthlyGoalStats('2027-01-05'), dec = s.monthlyGoalStats('2026-12-30');
    s.setGoal('month', 5000, '2027-03-10');
    const g = s.getGoals(), mar = s.monthlyGoalStats('2027-03-10');
    const bad = s.setGoal('month', 0, '2027-03-10');
    s.clearAll();
    return { wThis, wNext, over, big, after, jan, feb, clean, dec, g, mar, bad };
  });
  ok(ro.wThis.met && ro.wThis.metOn === '2027-01-18' && ro.wThis.todayOff && ro.wThis.banked === 400, 'met Monday; $400 earned on a day off is banked');
  ok(ro.wNext.carryIn === 400 && ro.wNext.goal === 600, 'next week starts $400 lighter');
  ok(ro.over.carryIn === 0, 'going over on the day you meet the goal doesn\'t roll over');
  ok(ro.big.goal === 0 && ro.big.met && ro.after.goal === 700, 'a $1,300 bank covers next week and $300 of the one after');
  ok(ro.jan.daysOff === 11 && ro.jan.banked === 300 && ro.feb.goal === 4000, 'months roll over the same way');
  ok(ro.clean.goal === 4300 && ro.clean.carryIn === 0 && ro.dec.goal === 4300, 'income from before 2027 never eats into the new goals');
  ok(ro.g.monthly === 5000 && ro.g.monthlySince === '2027-03-01' && ro.mar.goal === 5000 && ro.bad === false, 'a changed goal counts from the current month; $0 is refused');

  console.log('\n16) Income entry, Goals screen and the ledger');
  await page.evaluate(async () => { (await import('./js/store.js')).clearAll(); });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.tab[data-view=dashboard]').click();
  await page.locator('[data-quick=income]').click();
  await page.waitForTimeout(100);
  ok(await page.locator('#view-log.active').count() === 1 && await page.locator('#shift-form [name=source]').isVisible() && !(await page.locator('#shift-form [name=gross]').isVisible()), '"Add income" on Home opens the income fields, gig fields hidden');
  ok(!(await page.locator('#time-field').isVisible()), 'flat pay hides the time input');
  ok(await page.locator('#shift-form-title').innerText() === 'Add income', 'form title is "Add income"');
  const today = await page.evaluate(async () => (await import('./js/store.js')).todayISO());
  await page.fill('#shift-form [name=date]', today);
  await page.fill('#shift-form [name=amount]', '500');
  await page.fill('#shift-form [name=source]', 'Studio');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(120);
  ok(/Studio/.test(await page.locator('#log-list').innerText()) && /\$500/.test(await page.locator('#log-list').innerText()), 'income saved and listed');
  ok(await page.evaluate(async () => { const s = await import('./js/store.js'); return s.getIncomes().length === 1 && s.getShifts().length === 0; }), 'saved to income, not as a gig shift');
  await page.evaluate(async () => { const s = await import('./js/store.js'); s.addShift({ platform: 'flex', date: s.todayISO(), gross: 100, tips: 20, hours: 3, jobs: 8, miles: 20 }); });
  await page.locator('.tab[data-view=dashboard]').click();
  ok(/\$620\s*of \$4,300/.test(await page.locator('#hero').innerText()) && /\$620\s*of \$1,000/.test(await page.locator('#hero-week').innerText()), 'Home: $620 of $4,300 this month and of $1,000 this week');
  ok(/\$620 earned of \$4,300/.test(await page.locator('#climb svg').getAttribute('aria-label')), 'the climb describes itself to screen readers');
  await page.locator('.tab[data-view=goals]').click();
  await page.waitForTimeout(100);
  ok(/\$1,000/.test(await page.locator('#week-goal').innerText()) && /\$4,300/.test(await page.locator('#month-goal').innerText()), 'Goals: weekly and monthly cards');
  ok(!/\bper day\b|a day\b|\$350/i.test(await page.locator('#view-goals').innerText()), 'no daily goal on the screen');
  ok((await page.locator('#weeks-card svg .refline').count()) === 1, 'last weeks chart has the goal line');
  ok(/Studio/.test(await page.locator('#ledger').innerText()), 'ledger lists the income');
  await page.locator('#week-goal button', { hasText: 'Change' }).click();
  await page.locator('#week-goal input').fill('1200');
  await page.locator('#week-goal .goal-form button[type=submit]').click();
  await page.waitForTimeout(100);
  ok(/\$1,200/.test(await page.locator('#week-goal').innerText()) && await page.evaluate(async () => (await import('./js/store.js')).getGoals().weekly) === 1200, 'the weekly goal can be changed in place');
  await page.evaluate(() => { window.confirm = () => true; });
  await page.locator('#ledger [data-del="income"]').click();
  await page.waitForTimeout(120);
  const after = await page.evaluate(async () => { const s = await import('./js/store.js'); return { inc: s.getIncomes().length, shifts: s.getShifts().length }; });
  ok(after.inc === 0 && after.shifts === 1, 'deleting that income keeps the gig shift');

  console.log('\n16b) Savings goals and milestones');
  await page.evaluate(async () => { (await import('./js/store.js')).clearAll(); });
  await page.locator('.tab[data-view=dashboard]').click();
  await page.locator('#home-savings [data-goto=savings]').click();
  await page.fill('#saving-form [name=name]', 'New bike');
  await page.fill('#saving-form [name=target]', '1200');
  await page.locator('#saving-submit').click();
  await page.locator('#savings-list [data-save-open]').click();
  await page.fill('#dep-amount', '300');
  await page.locator('.dep-form [data-dep=in]').click();
  await page.waitForTimeout(80);
  await page.fill('#dep-amount', '50');
  await page.locator('.dep-form [data-dep=out]').click();
  await page.waitForTimeout(80);
  const sv = await page.evaluate(async () => (await import('./js/store.js')).getSavings()[0]);
  ok(sv.saved === 250 && sv.left === 950 && /\$250\s*of \$1,200/.test(await page.locator('#savings-list').innerText()), 'set aside $300, take out $50: $250 of $1,200');
  ok(await page.evaluate(async () => (await import('./js/store.js')).summarize([], [], undefined, []).totalIncome) === 0 && await page.locator('#month-goal').innerText().then((t) => /\$0/.test(t)), 'money set aside is never counted as income');
  await page.locator('#ms-several summary').click();
  await page.fill('#ms-paste', '2027-03-15 | Studio | Show the prototype | m_proto\n2027-02-01 | Studio | Print the poster\nsave | Rainy day | 3000 | 2027-12-01\nnot a line');
  await page.locator('#ms-paste-add').click();
  await page.waitForTimeout(100);
  ok(/2 milestones added, 1 savings goal added/.test(await page.locator('#ms-paste-note').innerText()) && await page.inputValue('#ms-paste') === 'not a line', 'pasting a list adds the good lines and leaves the bad one');
  const again = await page.evaluate(async () => { const s = await import('./js/store.js'); const r = s.addSummitLines('2027-03-16 | Studio | Show the prototype, v2 | m_proto\nsave | rainy day | 3500'); const m = s.getMilestones(); return { r, n: m.length, first: m[0].title, moved: m[1], rainy: s.getSavings().find((g) => g.name === 'rainy day') }; });
  ok(again.r.updated === 2 && again.n === 2 && again.moved.date === '2027-03-16' && again.moved.link === 'm_proto' && again.rainy.target === 3500 && again.rainy.by === '2027-12-01', 'pasting an edited list updates instead of doubling');
  ok(again.first === 'Print the poster', 'milestones run in date order');
  await page.locator('.tab[data-view=dashboard]').click();
  ok(await page.locator('#home-milestones .ms').count() === 2, 'Home shows what\'s next');
  await page.locator('#home-milestones .ms').first().locator('.tick').click();
  await page.waitForTimeout(80);
  ok(await page.locator('#home-milestones .ms').count() === 1 && await page.evaluate(async () => { const s = await import('./js/store.js'); const m = s.getMilestones()[0]; return m.done && m.doneOn === s.todayISO(); }), 'ticking one on Home marks it done today');
  await page.locator('.tab[data-view=goals]').click();
  await page.locator('#ms-list [data-ms-edit]').first().click();
  await page.fill('#ms-form [name=title]', 'Show the prototype again');
  await page.locator('#ms-submit').click();
  await page.waitForTimeout(80);
  ok(/Show the prototype again/.test(await page.locator('#ms-list').innerText()), 'a milestone can be edited');
  const bk = await page.evaluate(async () => { const s = await import('./js/store.js'); const j = s.exportJSON(); s.clearAll(); const empty = s.getMilestones().length + s.getSavings().length + s.getDeposits().length; s.importJSON(j); return { empty, m: s.getMilestones().length, g: s.getSavings().length, d: s.getDeposits().length, link: s.getMilestones()[1].link }; });
  ok(bk.empty === 0 && bk.m === 2 && bk.g === 2 && bk.d === 2 && bk.link === 'm_proto', 'savings and milestones survive a backup and restore');
  const xss = await page.evaluate(async () => { const s = await import('./js/store.js'); s.addMilestone({ title: '<img src=x onerror="window.__x=1">', date: '2027-05-01', group: '<b>g</b>' }); s.addSaving({ name: '<img src=x onerror="window.__x=1">', target: 5 }); await new Promise((r) => setTimeout(r, 100)); return window.__x; });
  ok(!xss, 'names are shown as text, never run as HTML');

  console.log('\n16c) Data saved by the previous version opens unchanged');
  {
    const c = await newCtx({ width: 390, height: 844 });
    const p = await c.newPage();
    await p.addInitScript(() => localStorage.setItem('gigtracker.v1', JSON.stringify({
      version: 1, rev: 9, settings: { mpg: 31, fuelPrice: 4.1, weekStart: 1, minPerMile: 1.5, minPerHour: 20 },
      shifts: [{ id: 'a', platform: 'flex', date: '2026-10-01', hours: 3.5, gross: 92.75, tips: 0, jobs: 20, miles: 30, tag: 'Express', scheduledHours: 3.5, startTime: '17:30', endTime: '21:00', createdAt: '2026-10-01T00:00:00Z' }],
      expenses: [{ id: 'b', date: '2026-10-01', category: 'Fuel', amount: 3.97, note: 'Auto', platform: 'flex', linkedShiftId: 'a', createdAt: '2026-10-01T00:00:00Z' }],
      trips: [{ id: 'c', date: '2026-09-20', miles: 8.2, durationMs: 1200000 }],
      incomes: [{ id: 'd', date: '2026-10-02', source: 'Studio', amount: 640, createdAt: '2026-10-02T00:00:00Z' }],
      plans: [{ id: 'e', date: '2026-10-05', platform: 'flex', startTime: '08:00', endTime: '11:00', hours: 3, estimate: 79.5, createdAt: '2026-10-03T00:00:00Z' }],
    })));
    const perr = []; p.on('pageerror', (e) => perr.push(e.message));
    await p.goto(base + '/#campaign');
    await p.waitForTimeout(200);
    ok(await p.locator('#view-goals.active').count() === 1, 'an old Campaign bookmark opens Goals');
    const o = await p.evaluate(async () => { const s = await import('./js/store.js'); return { sh: s.getShifts()[0], ex: s.getExpenses()[0].amount, tr: s.getTrips().length, inc: s.getIncomes()[0].amount, pl: s.getPlans().length, set: s.getSettings(), y: s.taxSummary('2026').totalIncome, m: s.getMilestones().length }; });
    ok(o.sh.gross === 92.75 && o.sh.startTime === '17:30' && o.ex === 3.97 && o.tr === 1 && o.inc === 640 && o.pl === 1 && o.y === 732.75 && o.m === 0, 'shifts, expenses, drives, income and plans are all there');
    ok(o.set.mpg === 31 && o.set.fuelPrice === 4.1, 'and the settings');
    for (const v of ['dashboard', 'goals', 'log', 'trends', 'settings']) await p.locator(`.tab[data-view=${v}]`).click();
    ok(perr.length === 0, 'every screen opens on it without errors' + perr.slice(0, 2).join(' | '));
    await c.close();
  }

  console.log('\n17) Cloud sync — store hooks + UI (no network)');
  const syncStore = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    s.addShift({ platform: 'flex', date: '2026-09-14', gross: 100, tips: 20, hours: 3 });
    const local = s.getShifts()[0];
    const rev1 = s.getRev();
    const origins = [];
    const off = s.onChange((_db, o) => origins.push(o));
    s.applyRecords([
      { col: 'shifts', id: 'r1', data: { platform: 'doordash', date: '2026-09-13', gross: 50, tips: 10, hours: 2 } },
      { col: 'shifts', id: local.id, data: { ...local, gross: 120 } },
      { col: 'plans', id: 'p1', data: { date: '2026-09-15', platform: 'flex', estimate: 80 } },
      { col: 'settings', id: 'main', data: { fuelPrice: 3.99 } },
    ]);
    const mid = { ids: s.getShifts().map((x) => x.id).sort(), gross: s.getShifts().find((x) => x.id === local.id).gross, plans: s.getPlans().length, fuel: s.getSettings().fuelPrice, mpg: s.getSettings().mpg, rev: s.getRev() };
    s.applyRecords([{ col: 'plans', id: 'p1', data: null }, { col: 'bogus', id: 'x', data: { a: 1 } }]);
    off();
    return { rev1, mid, uuid: /^[0-9a-f-]{36}$/.test(local.id), plansAfterDelete: s.getPlans().length, origins };
  });
  ok(syncStore.rev1 > 0, 'getRev bumps on a local change');
  ok(syncStore.uuid, 'record ids are UUIDs (unique across devices)');
  ok(syncStore.mid.ids.length === 2 && syncStore.mid.gross === 120 && syncStore.mid.plans === 1, 'applyRecords upserts per record (new shift + edited shift + plan)');
  ok(syncStore.mid.fuel === 3.99 && syncStore.mid.mpg === 25, 'applyRecords settings: synced value applied, missing ones defaulted');
  ok(syncStore.mid.rev === syncStore.rev1, 'remote records don\'t bump the local rev');
  ok(syncStore.plansAfterDelete === 0, 'applyRecords null data = deleted elsewhere; unknown collections ignored');
  ok(syncStore.origins.every((o) => o === 'remote'), 'remote applies notify with origin "remote" (never re-pushed)');

  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.tab[data-view=settings]').click();
  await page.waitForTimeout(100);
  ok((await page.locator('#sync-card').count()) === 1, 'Cloud sync card present in Settings');
  // The app ships with its Firebase config built in: no paste box, just sign-in.
  ok((await page.locator('#sync-config-field.hidden').count()) === 1, 'built-in config: no paste-config box');
  ok((await page.locator('#sync-auth:not(.hidden) #sync-google').count()) === 1, 'built-in config: "Sign in with Google" shown straight away');
  ok((await page.locator('#sync-email-box.hidden').count()) === 1, 'email sign-in tucked away until asked for');
  await page.locator('#sync-email-toggle').click();
  ok((await page.locator('#sync-email-box:not(.hidden) #sync-email').count()) === 1, '"Use email instead" reveals email + password');
  ok((await page.locator('#sync-account.hidden').count()) === 1, 'account panel hidden while signed out');

  console.log('\n18) Tax summary');
  const tx = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    s.updateSettings({ mileageRate: 0.70, taxRate: 0.25 });
    s.addShift({ platform: 'flex', date: '2026-03-01', gross: 1000, tips: 200, hours: 40, miles: 500, jobs: 100 });
    s.addExpense({ date: '2026-04-01', category: 'Phone', amount: 100 });
    s.addIncome({ date: '2026-05-01', source: 'Studio', amount: 3000 });
    s.addShift({ platform: 'flex', date: '2025-12-31', gross: 999, tips: 0, hours: 1, miles: 1 }); // other year — ignored
    return s.taxSummary('2026');
  });
  ok(Math.abs(tx.totalIncome - 4200) < 0.01, 'tax: total income = gig 1200 + manual 3000 = 4200');
  ok(Math.abs(tx.mileageDeduction - 350) < 0.01, 'tax: standard mileage = 500×0.70 = 350');
  ok(Math.abs(tx.deduction - 350) < 0.01, 'tax: deduction applied = larger(exp 100, mileage 350)');
  ok(Math.abs(tx.taxable - 3850) < 0.01, 'tax: taxable = 4200 − 350 = 3850');
  ok(Math.abs(tx.estTax - 962.5) < 0.01, 'tax: estimated tax = 3850×25% = 962.50');
  ok(Math.abs(tx.quarterly - 240.625) < 0.01, 'tax: quarterly set-aside = 240.63');
  ok(tx.byCat.Phone === 100, 'tax: expenses grouped by category');

  console.log('\n18b) summarize folds manual income into totals, rates stay gig-only');
  const sum = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    const shifts = [{ platform: 'flex', date: '2026-06-01', gross: 200, tips: 0, hours: 10, miles: 50, jobs: 20 }];
    const expenses = [{ date: '2026-06-01', category: 'Fuel', amount: 20 }];
    const incomes = [{ date: '2026-06-01', source: 'Studio', amount: 300 }];
    const settings = { mileageRate: 0.70, taxRate: 0.25 };
    const gigOnly = s.summarize(shifts, expenses, settings);          // no incomes
    const combined = s.summarize(shifts, expenses, settings, incomes); // with manual income
    return { gigOnly, combined };
  });
  ok(sum.combined.gigIncome === 200 && sum.combined.manualIncome === 300 && sum.combined.totalIncome === 500,
    'combined: gig 200 + manual 300 = total 500');
  ok(Math.abs(sum.combined.net - 480) < 0.01, 'combined net = 500 total − 20 expense = 480');
  ok(Math.abs(sum.gigOnly.net - 180) < 0.01, 'gig-only net (no incomes) = 200 − 20 = 180 (back-compat)');
  ok(Math.abs(sum.combined.perHour - 20) < 0.01, '$/hr stays gig-only: 200/10 = $20 (manual excluded)');
  ok(Math.abs(sum.combined.perMile - 4) < 0.01, '$/mi stays gig-only: 200/50 = $4');
  ok(Math.abs(sum.combined.perJob - 10) < 0.01, 'per-delivery stays gig-only: 200/20 = $10');
  // taxable uses total income: max(0, 500 − max(20 exp, 50×0.70=35 mileage)) = 465
  ok(Math.abs(sum.combined.taxableEstimate - 465) < 0.01, 'taxable uses total income = 500 − 35 = 465');

  console.log('\n18c) Dashboard net income combines gig + manual (UI)');
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    s.addShift({ platform: 'doordash', date: s.todayISO(), gross: 100, tips: 0, hours: 5, miles: 25, jobs: 10, mpg: 0 });
    s.addIncome({ date: s.todayISO(), source: 'Studio', amount: 250 });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#period-pills .seg[data-period=all]').click();
  await page.waitForTimeout(100);
  const dash = await page.locator('#money-card').innerText() + await page.locator('#gig-card').innerText();
  ok(/\$350\b/.test(dash), 'net income shows $350 (100 gig + 250 manual)');
  ok(/250 other/.test(dash) || /\$250/.test(dash), 'net sub shows the manual-income split');
  ok(/\$20\.00/.test(dash), '$/hour = $20.00 (100/5, gig-only — manual not folded in)');
  ok((await page.locator('#earn-legend').innerText()).includes('Other income'), 'earnings chart legend gains "Other income"');

  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(async () => { const s = await import('./js/store.js'); s.clearAll(); s.addShift({ platform: 'flex', date: '2026-06-01', gross: 400, tips: 50, hours: 20, miles: 200, jobs: 40 }); s.addIncome({ date: '2026-06-02', source: 'Studio', amount: 1000 }); });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.tab[data-view=trends]').click();
  await page.waitForTimeout(150);
  ok((await page.locator('#tax-summary-card').count()) === 1, 'tax summary card present in Trends');
  ok((await page.locator('#tax-summary-body .tax-row').count()) >= 5, 'tax summary rows rendered');
  ok(/Total income/.test(await page.locator('#tax-summary-body').innerText()), 'tax summary shows Total income');

  console.log('\n19) Time input: Duration ⇄ Start – Finish toggle');
  const hb = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    return { day: s.hoursBetween('09:00', '12:20'), night: s.hoursBetween('22:00', '01:30'), bad: s.hoursBetween('9am', '12:00'), same: s.hoursBetween('09:00', '09:00') };
  });
  ok(hb.same === 0, 'identical start/finish → 0 (not a 24 h shift)');
  ok(Math.abs(hb.day - 10 / 3) < 1e-9, 'hoursBetween 09:00 → 12:20 = 3h20m');
  ok(Math.abs(hb.night - 3.5) < 1e-9, 'hoursBetween 22:00 → 01:30 = 3.5 h (overnight)');
  ok(hb.bad === 0, 'invalid time → 0');

  await page.evaluate(async () => { (await import('./js/store.js')).clearAll(); localStorage.removeItem('gigtracker.timeMode'); });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.tab[data-view=log]').click();
  ok(await page.locator('#time-duration').isVisible() && !(await page.locator('#time-range').isVisible()), 'defaults to Duration mode');
  await page.locator('#time-mode button[data-mode=range]').click();
  ok(await page.locator('#time-range').isVisible() && !(await page.locator('#time-duration').isVisible()), 'toggle shows start/finish inputs');
  ok(await page.evaluate(() => localStorage.getItem('gigtracker.timeMode')) === 'range', 'mode remembered on this device');

  // Flex block preset fills the finish time from the start time.
  await page.fill('#shift-form [name=startTime]', '09:00');
  await page.locator('#shift-blockpreset .chip[data-val="3"]').click();
  ok(await page.inputValue('#shift-form [name=endTime]') === '12:00', '3:00 block preset → finish 12:00');
  await page.fill('#shift-form [name=endTime]', '12:20');
  await page.fill('#shift-form [name=gross]', '100');
  ok(/3h 20m/.test(await page.locator('#time-range-dur').innerText()), 'live duration shows 3h 20m');
  ok(/111/.test(await page.locator('#shift-live').innerText()) && /Block time/.test(await page.locator('#shift-live').innerText()), 'live block time = 111% (3h20 of 3h)');

  // Only one of the two times → blocked.
  await page.fill('#shift-form [name=endTime]', '');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(100);
  ok(await page.evaluate(async () => (await import('./js/store.js')).getShifts().length) === 0, 'start without finish is not saved');
  await page.fill('#shift-form [name=endTime]', '09:00');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(100);
  ok(await page.evaluate(async () => (await import('./js/store.js')).getShifts().length) === 0, 'finish == start is not saved');

  await page.fill('#shift-form [name=endTime]', '12:20');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(150);
  const saved = await page.evaluate(async () => (await import('./js/store.js')).getShifts()[0]);
  ok(saved && Math.abs(saved.hours - 10 / 3) < 1e-6 && saved.startTime === '09:00' && saved.endTime === '12:20', 'saved hours 3.333 + start/finish times');
  ok(await page.locator('#time-range').isVisible() && await page.inputValue('#shift-form [name=startTime]') === '', 'form resets, stays in remembered mode');

  // Overnight shift.
  await page.fill('#shift-form [name=startTime]', '22:00');
  await page.fill('#shift-form [name=endTime]', '01:30');
  ok(/3h 30m/.test(await page.locator('#time-range-dur').innerText()) && /overnight/.test(await page.locator('#time-range-dur').innerText()), 'overnight 22:00 → 01:30 = 3h 30m, flagged');
  await page.locator('#shift-reset').click();

  // Editing a start–finish shift reopens in that mode; toggling copies the length over.
  await page.locator('#time-mode button[data-mode=duration]').click(); // device preference → duration
  await page.locator('#log-list .record[data-type=shift] .rec-main').first().click();
  await page.waitForTimeout(150);
  ok(await page.locator('#time-range').isVisible() && await page.inputValue('#shift-form [name=startTime]') === '09:00', 'edit reopens a start–finish shift in that mode');
  await page.locator('#time-mode button[data-mode=duration]').click();
  ok(await page.inputValue('#shift-form [name=hoursH]') === '3' && await page.inputValue('#shift-form [name=hoursM]') === '20', 'switching to Duration carries 3h 20m over');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(150);
  const dur = await page.evaluate(async () => (await import('./js/store.js')).getShifts()[0]);
  ok(Math.abs(dur.hours - 10 / 3) < 1e-6 && dur.startTime === '' && dur.endTime === '', 'saving in Duration mode keeps hours, clears clock times');

  console.log('\n20) Income under Platform: flat vs paid by hour, combined list, convert');
  const ni = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    const h = s.addIncome({ date: '2026-10-01', source: 'Studio', payType: 'hourly', rate: 45, hours: 10 / 3, startTime: '13:00', endTime: '16:20' });
    const toFlat = s.updateIncome(h.id, { payType: 'flat', amount: 300 });
    const legacy = s.addIncome({ date: '2026-10-02', source: 'Old', amount: 200 });
    const flatTimes = s.addIncome({ date: '2026-10-03', source: 'X', amount: 50, startTime: '09:00', endTime: '10:00' });
    s.clearAll();
    return { h, toFlat, legacy, flatTimes };
  });
  ok(ni.h.payType === 'hourly' && ni.h.amount === 150, 'hourly income: $45/hr × 3h20m = $150.00 (derived)');
  ok(ni.toFlat.payType === 'flat' && ni.toFlat.amount === 300 && ni.toFlat.rate === 0 && ni.toFlat.hours === 0 && ni.toFlat.startTime === '', 'switching to flat clears rate/hours/times');
  ok(ni.legacy.payType === 'flat' && ni.legacy.amount === 200, 'older income records read as flat (back-compat)');
  ok(ni.flatTimes.startTime === '' && ni.flatTimes.endTime === '', 'flat income keeps no clock times');

  await page.evaluate(async () => {
    const s = await import('./js/store.js');
    localStorage.removeItem('gigtracker.payType'); localStorage.removeItem('gigtracker.timeMode');
    const y = new Date(); y.setDate(y.getDate() - 1);
    s.addShift({ platform: 'doordash', date: s.isoDate(y), gross: 60, tips: 10, hours: 3 });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.tab[data-view=log]').click();
  await page.locator('#shift-platform .chip[data-val=income]').click();
  await page.locator('#pay-type button[data-pay=hourly]').click();
  ok(await page.locator('#time-field').isVisible() && await page.locator('#shift-form [name=rate]').isVisible() && !(await page.locator('#shift-form [name=amount]').isVisible()), 'Paid by hour shows rate + time input');
  ok(await page.evaluate(() => localStorage.getItem('gigtracker.payType')) === 'hourly', 'pay type remembered on this device');
  await page.fill('#shift-form [name=source]', 'Studio');
  await page.fill('#shift-form [name=rate]', '45');
  await page.locator('#shift-submit').click(); // no time yet → blocked
  await page.waitForTimeout(100);
  ok(await page.evaluate(async () => (await import('./js/store.js')).getIncomes().length) === 0, 'hourly income without time is not saved');
  await page.locator('#time-mode button[data-mode=range]').click();
  await page.fill('#shift-form [name=startTime]', '13:00');
  await page.fill('#shift-form [name=endTime]', '16:20');
  ok(/\$150\.00/.test(await page.locator('#shift-live').innerText()), 'live income = $150.00 (3h20m × $45)');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(150);
  const hi = await page.evaluate(async () => (await import('./js/store.js')).getIncomes()[0]);
  ok(hi && hi.payType === 'hourly' && hi.amount === 150 && hi.startTime === '13:00' && hi.endTime === '16:20', 'saved hourly income with start/finish');
  const firstRow = page.locator('#log-list .record').first();
  ok(await firstRow.getAttribute('data-type') === 'income' && /3h 20m at \$45\.00\/hr \(13:00–16:20\)/.test(await firstRow.innerText()), 'combined list: today\'s income first, shows rate × time');
  ok((await page.locator('#log-list .record[data-type=shift]').count()) === 1, 'combined list still has yesterday\'s shift');

  // Edit reopens on Income / Paid by hour / start–finish, then convert to a gig shift.
  await firstRow.locator('.rec-main').click();
  await page.waitForTimeout(150);
  ok(await page.locator('#shift-platform .chip.active').getAttribute('data-val') === 'income'
    && await page.locator('#pay-type button.active').getAttribute('data-pay') === 'hourly'
    && await page.inputValue('#shift-form [name=rate]') === '45'
    && await page.inputValue('#shift-form [name=startTime]') === '13:00', 'editing income restores platform, pay type, rate and times');
  ok(/Edit income/i.test(await page.locator('#shift-form-title').innerText()), 'title reads "Edit income"');
  await page.locator('#shift-platform .chip[data-val=doordash]').click();
  await page.fill('#shift-form [name=gross]', '80');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(150);
  const conv = await page.evaluate(async () => { const s = await import('./js/store.js'); return { inc: s.getIncomes().length, shifts: s.getShifts().length }; });
  ok(conv.inc === 0 && conv.shifts === 2, 'switching an income entry to DoorDash converts it (no duplicate)');
  await page.locator('#log-list .record[data-type=shift] .rec-main').first().click();
  await page.waitForTimeout(150);
  await page.locator('#shift-platform .chip[data-val=income]').click();
  await page.locator('#pay-type button[data-pay=flat]').click();
  await page.fill('#shift-form [name=source]', 'Consulting');
  await page.fill('#shift-form [name=amount]', '70');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(150);
  const conv2 = await page.evaluate(async () => { const s = await import('./js/store.js'); return { inc: s.getIncomes().length, shifts: s.getShifts().length }; });
  ok(conv2.inc === 1 && conv2.shifts === 1, 'switching a shift to Income converts it the other way');

  // Goals "Add income" opens the shared form on Income.
  await page.locator('.tab[data-view=goals]').click();
  await page.locator('#goals-add-income').click();
  await page.waitForTimeout(150);
  ok(await page.locator('#view-log.active').count() === 1 && await page.locator('#shift-platform .chip.active').getAttribute('data-val') === 'income', 'Goals "Add income" opens the form with Income selected');

  console.log('\n21) Planner (store): plans, status, overlaps, suggestion, trajectory');
  const pl = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    const flex = s.addPlan({ date: '2027-01-20', platform: 'flex', startTime: '09:00', endTime: '12:30', tag: 'Express', estimate: 84, source: 'ignored' });
    const inc = s.addPlan({ date: '2027-01-20', platform: 'income', estimate: 300, source: 'Studio', tag: 'Express' });
    const overlap = s.planOverlaps({ date: '2027-01-20', startTime: '12:00', endTime: '14:00' }).length;
    const adjacent = s.planOverlaps({ date: '2027-01-20', startTime: '12:30', endTime: '14:00' }).length;
    const otherDay = s.planOverlaps({ date: '2027-01-21', startTime: '10:00', endTime: '11:00' }).length;
    const statuses = { past: s.planStatus(flex, '2027-01-21'), today: s.planStatus(flex, '2027-01-20'), future: s.planStatus(flex, '2027-01-19') };
    const sh = s.addShift({ platform: 'flex', date: '2027-01-20', gross: 90, hours: 3.5 });
    s.markPlanLogged(flex.id, 'shift', sh.id);
    const loggedStatus = s.planStatus(s.getPlans().find((p) => p.id === flex.id), '2027-01-21');
    s.deleteShift(sh.id);
    const afterDelete = s.planStatus(s.getPlans().find((p) => p.id === flex.id), '2027-01-21');
    // suggested $/hr from history
    s.clearAll();
    s.addShift({ platform: 'doordash', date: '2027-01-14', gross: 100, hours: 4 });
    s.addShift({ platform: 'doordash', date: '2027-01-15', gross: 60, hours: 2 });
    s.addShift({ platform: 'flex', date: '2027-01-15', gross: 30, hours: 1 });
    const rateDD = s.suggestedRate('doordash', '2027-01-18');
    const rateOther = s.suggestedRate('other', '2027-01-18'); // no history → all platforms
    // weekly trajectory: week Jan 18 to 24, now Wed 1/20
    s.clearAll();
    s.addIncome({ date: '2027-01-18', source: 'X', amount: 200 });
    s.addPlan({ date: '2027-01-19', platform: 'flex', startTime: '09:00', endTime: '12:00', estimate: 999 }); // missed → excluded
    s.addPlan({ date: '2027-01-20', platform: 'flex', startTime: '09:00', endTime: '12:00', estimate: 300 });
    s.addPlan({ date: '2027-01-21', platform: 'doordash', startTime: '17:00', endTime: '21:00', estimate: 200 });
    const p9 = s.addPlan({ date: '2027-01-22', platform: 'flex', startTime: '09:00', endTime: '13:00', estimate: 400 });
    const wk = s.weeklyGoalStats('2027-01-20');
    const traj = s.trajectory('2027-01-18', '2027-01-22', '2027-01-20');
    s.deletePlan(p9.id);
    const wkShort = s.weeklyGoalStats('2027-01-20');
    s.clearAll();
    return { flex, inc, overlap, adjacent, otherDay, statuses, loggedStatus, afterDelete, rateDD, rateOther, wk, traj, wkShort };
  });
  ok(pl.flex.hours === 3.5 && pl.flex.tag === 'Express' && pl.flex.source === '', 'flex plan: 3.5 h from 09:00–12:30, keeps tag, no source');
  ok(pl.inc.source === 'Studio' && pl.inc.tag === '' && pl.inc.hours === 0, 'income plan: keeps source, no tag, times optional');
  ok(pl.overlap === 1 && pl.adjacent === 0 && pl.otherDay === 0, 'overlap: 12:00–14:00 clashes; back-to-back and other days don\'t');
  ok(pl.statuses.past === 'missed' && pl.statuses.today === 'today' && pl.statuses.future === 'upcoming', 'status: missed / today / upcoming');
  ok(pl.loggedStatus === 'logged' && pl.afterDelete === 'missed', 'logged while its shift exists; back to missed if the shift is deleted');
  ok(Math.abs(pl.rateDD - 160 / 6) < 0.01, 'suggested DoorDash rate = $160 / 6h = $26.67/hr');
  ok(Math.abs(pl.rateOther - 190 / 7) < 0.01, 'no history on a platform → falls back to all platforms');
  ok(pl.wk.planned === 900 && pl.wk.projected === 1100, 'week: $200 earned + $900 planned (missed plan excluded) = $1,100');
  ok(pl.wk.projMet && pl.wk.projMetOn === '2027-01-22' && pl.wk.projDaysOff === 2, 'plan reaches $1,000 on Fri → Sat & Sun off');
  ok(pl.traj[1].planned === 0 && pl.traj[2].planned === 300 && pl.traj[0].actual === 200, 'trajectory: actual by day, planned only from today on');
  ok(!pl.wkShort.projMet && pl.wkShort.shortfall === 300, 'drop a plan → $300 short, flagged');
  const plSync = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    s.addPlan({ date: '2027-01-23', platform: 'flex', startTime: '09:00', endTime: '11:00', estimate: 50 });
    s.applyRecords([{ col: 'plans', id: 'remote-plan', data: { date: '2027-01-24', platform: 'doordash', startTime: '17:00', endTime: '20:00', estimate: 70 } }]);
    const merged = s.getPlans().length;
    const backup = s.exportJSON();
    s.clearAll();
    s.importJSON(backup);
    const restored = s.getPlans().map((p) => p.estimate).sort().join(',');
    s.clearAll();
    return { merged, restored };
  });
  ok(plSync.merged === 2, 'plans synced from another device sit alongside local ones');
  ok(plSync.restored === '50,70', 'plans survive backup export → restore');

  console.log('\n22) Planner (UI): plan, suggest, overlap, trajectory, Log it');
  await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    const d = new Date(); d.setDate(d.getDate() - 3);
    s.addShift({ platform: 'doordash', date: s.isoDate(d), gross: 100, tips: 0, hours: 4 }); // → $25/hr
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.tab[data-view=log]').click();
  await page.locator('#log-segmented .seg[data-log=plan]').click();
  ok(await page.locator('#plan-form').isVisible() && !(await page.locator('#shift-form').isVisible()), 'Plan segment shows the plan form');
  ok(/Planned work/.test(await page.locator('#log-list-title').innerText()), 'list titled "Planned work"');
  await page.locator('#plan-platform .chip[data-val=doordash]').click();
  ok(!(await page.locator('#plan-blockpreset').isVisible()), 'block length/type only for Flex');
  await page.fill('#plan-form [name=startTime]', '18:00');
  await page.fill('#plan-form [name=endTime]', '21:00');
  ok(await page.locator('#plan-est-hint').innerText() === '' && await page.getAttribute('#plan-form [name=estimate]', 'placeholder') === 'optional', 'DoorDash: no estimate pre-filled from your average ($25/hr history ignored)');
  await page.fill('#plan-form [name=estimate]', '75');
  ok(/This brings the week to \$75, \$925 short of \$1,000/.test(await page.locator('#plan-check').innerText()), 'shows the week-goal impact');
  await page.locator('#plan-submit').click();
  await page.waitForTimeout(120);
  const p1 = await page.evaluate(async () => (await import('./js/store.js')).getPlans()[0]);
  ok(p1 && p1.estimate === 75 && p1.platform === 'doordash', 'typed estimate ($75) saved');

  await page.locator('#plan-platform .chip[data-val=flex]').click();
  await page.locator('#plan-blockpreset .chip[data-val="3.5"]').click();
  await page.fill('#plan-form [name=startTime]', '17:30');
  ok(await page.inputValue('#plan-form [name=endTime]') === '21:00', '3:30 block from 17:30 → finish 21:00');
  ok(/Overlaps 18:00–21:00 DoorDash/.test(await page.locator('#plan-check').innerText()), 'overlap with the DoorDash plan flagged');
  await page.fill('#plan-form [name=startTime]', '09:00');
  ok(await page.inputValue('#plan-form [name=endTime]') === '12:30' && !/Overlaps/.test(await page.locator('#plan-check').innerText()), 'moving the start moves the finish; no overlap');
  ok(/blank uses \$92\.75, Flex's standard \$26\.50\/hr/.test(await page.locator('#plan-est-hint').innerText()), 'Flex 3:30 block: blank = $92.75 at the standard $26.50/hr');
  await page.locator('#plan-tag .chip[data-val=Express]').click();
  await page.fill('#plan-form [name=estimate]', '84');
  await page.locator('#plan-submit').click();
  await page.waitForTimeout(120);
  ok(await page.evaluate(async () => (await import('./js/store.js')).getPlans().length) === 2, 'second plan saved');
  ok(/\$159/.test(await page.locator('#log-list .plan-day').first().innerText()) && (await page.locator('#log-list .plan-log').count()) === 2, 'agenda: day header with total + "Log it" on today\'s plans');

  // Goals: what the plan adds.
  await page.locator('.tab[data-view=dashboard]').click();
  ok(/Planned work brings \$159 of it/.test(await page.locator('#hero-week').innerText()), 'Home: planned work counts toward the week');
  await page.locator('.tab[data-view=goals]').click();
  await page.waitForTimeout(100);
  ok(await page.locator('#week-goal .bar .plan').count() === 1, 'weekly card: hatched planned part on the bar');
  ok((await page.locator('#traj-card svg .bar.planned').count()) >= 1, 'chart shows dashed planned bars');
  ok(/\$159 planned across 2 blocks/.test(await page.locator('#traj-card').innerText()), 'and says $159 across 2 blocks');

  // Log it → real shift prefilled from the plan, linked on save.
  await page.locator('.tab[data-view=log]').click();
  await page.locator('#log-segmented .seg[data-log=plan]').click();
  const flexRow = page.locator('#log-list .plan-row', { hasText: '09:00–12:30' });
  await flexRow.locator('.plan-log').click();
  await page.waitForTimeout(150);
  ok(await page.locator('#shift-form').isVisible() && /Log planned block/i.test(await page.locator('#shift-form-title').innerText()), 'Log it opens the shift form ("Log planned block")');
  ok(await page.locator('#shift-platform .chip.active').getAttribute('data-val') === 'flex'
    && await page.inputValue('#shift-form [name=gross]') === '92.75'
    && await page.inputValue('#shift-form [name=startTime]') === '09:00'
    && await page.locator('#shift-tag .chip.active').getAttribute('data-val') === 'Express'
    && await page.locator('#shift-blockpreset .chip.active').getAttribute('data-val') === '3.5', 'prefilled: Flex, base pay $92.75 (3.5 h × $26.50), 09:00–12:30, Express, 3:30 block');
  await page.fill('#shift-form [name=gross]', '92');
  await page.locator('#shift-submit').click();
  await page.waitForTimeout(150);
  const lg = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    const p = s.getPlans().find((x) => x.startTime === '09:00');
    return { status: s.planStatus(p), shifts: s.getShifts().length, todayPlanned: s.trajectory(s.todayISO(), s.todayISO())[0].planned };
  });
  ok(lg.status === 'logged' && lg.shifts === 2, 'saving links the plan (logged) and adds the real shift');
  ok(lg.todayPlanned === 75, 'logged plan leaves the trajectory (only the $75 Dasher plan remains)');
  await page.locator('#log-segmented .seg[data-log=plan]').click();
  const loggedRow = page.locator('#log-list .plan-row', { hasText: '09:00–12:30' });
  ok(/Logged/.test(await loggedRow.innerText()) && /\$92/.test(await loggedRow.innerText()) && /\$84 planned/.test(await loggedRow.innerText()), 'agenda shows Logged, $92 with $84 planned');

  // Edit + delete.
  await page.locator('#log-list .plan-row', { hasText: '18:00–21:00' }).locator('.rec-main').click();
  await page.waitForTimeout(100);
  ok(/Edit plan/i.test(await page.locator('#plan-form-title').innerText()) && await page.inputValue('#plan-form [name=estimate]') === '75', 'tapping a plan opens it for editing');
  await page.evaluate(() => { window.confirm = () => true; });
  await page.locator('#log-list .plan-row', { hasText: '18:00–21:00' }).locator('.rec-del').click();
  await page.waitForTimeout(120);
  ok(await page.evaluate(async () => (await import('./js/store.js')).getPlans().length) === 1, 'deleting a plan removes it');

  console.log('\n25c) "Log this block?" prompt');
  const due = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    const now = '2026-10-14';
    const a = s.addPlan({ date: '2026-10-14', platform: 'doordash', startTime: '11:00', endTime: '14:00', estimate: 90 });
    const b = s.addPlan({ date: '2026-10-14', platform: 'flex', startTime: '17:00', endTime: '20:30', estimate: 96 });
    const night = s.addPlan({ date: '2026-10-13', platform: 'doordash', startTime: '22:00', endTime: '01:00', estimate: 70 });
    const any = s.addPlan({ date: '2026-10-14', platform: 'income', source: 'Studio', estimate: 200 });
    s.addPlan({ date: '2026-10-09', platform: 'flex', startTime: '06:00', endTime: '09:00', estimate: 80 }); // too old to nag
    const at = (min) => s.plansToLog({ nowISO: now, nowMin: min }).map((p) => p.id);
    const r = { at1059: at(10 * 60 + 59), at1100: at(11 * 60), at1700: at(17 * 60), at2100: at(21 * 60), ids: { a: a.id, b: b.id, night: night.id, any: any.id } };
    const before = s.trajectory('2026-10-15', '2026-10-15', now)[0].planned;
    const c = s.addPlan({ date: '2026-10-15', platform: 'flex', startTime: '08:00', endTime: '11:00', estimate: 88 });
    const withC = s.trajectory('2026-10-15', '2026-10-15', now)[0].planned;
    s.skipPlan(c.id);
    r.traj = { before, withC, afterSkip: s.trajectory('2026-10-15', '2026-10-15', now)[0].planned, status: s.planStatus(s.getPlans().find((p) => p.id === c.id), now) };
    s.skipPlan(a.id);
    r.afterSkip = at(14 * 60);
    return r;
  });
  ok(due.at1059.join() === due.ids.night, 'due: last night\'s 22:00 block — not the 11:00 lunch block before it starts');
  ok(due.at1100.join() === [due.ids.night, due.ids.a].join(), 'due at 11:00 (its start): overnight block, then lunch (oldest first); old plans ignored');
  ok(due.at1700.join() === [due.ids.night, due.ids.a, due.ids.b].join(), 'due at 17:00: + the 17:00–20:30 block as it starts');
  ok(due.at2100.join() === [due.ids.night, due.ids.a, due.ids.b, due.ids.any].join(), 'due at 21:00: + the "anytime" income');
  ok(due.traj.withC === due.traj.before + 88 && due.traj.afterSkip === due.traj.before && due.traj.status === 'skipped', '"didn\'t work it" drops a plan from the trajectory (status: skipped)');
  ok(!due.afterSkip.includes(due.ids.a), 'a skipped block is never asked about again');

  {
    const dctx = await newCtx({ width: 390, height: 844 });
    const ph = await dctx.newPage();
    await ph.goto(base + '/index.html');
    await ph.evaluate(async () => {
      const s = await import('./js/store.js');
      s.clearAll();
      const y = new Date(); y.setDate(y.getDate() - 1);
      s.addPlan({ date: s.isoDate(y), platform: 'flex', startTime: '06:00', endTime: '09:30', tag: 'Express', estimate: 96 });
      s.addPlan({ date: s.isoDate(y), platform: 'doordash', startTime: '17:00', endTime: '21:00', estimate: 118, note: 'dinner rush' });
    });
    await ph.reload();
    await ph.waitForTimeout(200);
    ok(await ph.locator('#due-sheet:not(.hidden)').count() === 1 && /06:00–09:30/.test(await ph.locator('#due-body').innerText()) && (await ph.locator('#due-count').innerText()) === '1 of 2', 'Home pops up yesterday\'s unlogged 06:00–09:30 block (1 of 2)');
    await ph.locator('.tab[data-view=trends]').click();
    ok(await ph.locator('#due-sheet.hidden').count() === 1, 'only on Home: hidden on other screens');
    await ph.locator('.tab[data-view=dashboard]').click();
    await ph.locator('#due-sheet [data-due=skip]').click();
    await ph.waitForTimeout(150);
    ok(/17:00–21:00/.test(await ph.locator('#due-body').innerText()) && (await ph.locator('#due-count').innerText()) === '', 'Didn\'t work it → next block (17:00–21:00) shows');
    await ph.locator('#due-sheet button[data-due=later]').click();
    ok(await ph.locator('#due-sheet.hidden').count() === 1, 'Later hides it…');
    await ph.reload();
    await ph.waitForTimeout(200);
    ok(await ph.locator('#due-sheet.hidden').count() === 1, '…and it stays quiet after a reload (snoozed 30 min)');
    await ph.evaluate(() => localStorage.removeItem('gigtracker.dueSnooze'));
    await ph.reload();
    await ph.waitForTimeout(200);
    await ph.locator('#due-sheet [data-due=log]').click();
    await ph.waitForTimeout(150);
    ok(await ph.locator('#view-log.active').count() === 1 && /Log planned block/i.test(await ph.locator('#shift-form-title').innerText()) && await ph.inputValue('#shift-form [name=gross]') === '', 'Log it → shift form from the plan (DoorDash pay left for you to enter)');
    await ph.locator('#shift-form [name=startTime]').fill('17:00');
    await ph.locator('#shift-form [name=endTime]').fill('21:10');
    await ph.locator('#shift-submit').click();
    await ph.waitForTimeout(150);
    await ph.evaluate(() => localStorage.removeItem('gigtracker.dueSnooze'));
    await ph.locator('.tab[data-view=dashboard]').click();
    await ph.waitForTimeout(150);
    ok(await ph.locator('#due-sheet.hidden').count() === 1, 'once logged, no more prompt');
    const sk = await ph.evaluate(async () => (await import('./js/store.js')).getPlans().map((p) => p.skipped));
    ok(sk.filter(Boolean).length === 1, 'the skipped flag is saved on the plan (syncs to other devices)');
    await dctx.close();
  }

  console.log('\n25d) 24-hour time fields');
  {
    const tctx = await newCtx({ width: 390, height: 844 });
    const tp = await tctx.newPage();
    await tp.goto(base + '/index.html');
    ok(await tp.locator('input[type=time]').count() === 0, 'no native time pickers (they show AM/PM on a US iPhone)');
    ok(await tp.locator('#shift-form [name=startTime]').getAttribute('inputmode') === 'numeric', 'time fields open the numeric keypad');
    await tp.locator('.tab[data-view=log]').click();
    await tp.locator('#log-segmented .seg[data-log=plan]').click();
    await tp.locator('#plan-platform .chip[data-val=flex]').click();
    await tp.locator('#plan-blockpreset .chip[data-val="3.5"]').click();
    const start = tp.locator('#plan-form [name=startTime]');
    const end = tp.locator('#plan-form [name=endTime]');
    const tap = async (el) => { await el.click(); await tp.waitForTimeout(60); }; // tap → old time selected
    await tap(start);
    await start.pressSequentially('173');
    ok(await start.inputValue() === '17:3' && await end.inputValue() === '', 'typing 173 → "17:3", and the form waits for a whole time');
    await start.pressSequentially('0');
    ok(await start.inputValue() === '17:30' && await end.inputValue() === '21:00', '1730 → 17:30; the 3:30 preset fills finish 21:00');
    await tap(end);
    await tap(start);
    await start.pressSequentially('9');
    await tap(end);
    ok(await start.inputValue() === '09:00' && await end.inputValue() === '12:30', '"9" completes to 09:00 on leaving the field (finish follows: 12:30)');
    await end.pressSequentially('1975');
    await tap(start);
    ok(await end.inputValue() === '12:30', 'an impossible time (19:75) reverts to the previous one');
    await start.press('ArrowUp');
    ok(await start.inputValue() === '09:15', '↑ steps 15 minutes');
    await tctx.close();
  }

  console.log('\n25f) Claude plugins: weekly summary (Anthropic API mocked)');
  {
    const wctx = await newCtx({ width: 390, height: 844 });
    const calls = [];
    const reply = { headline: 'A solid week: $555 in, goal covered Thursday.', verdict: 'on_track', highlights: ['Best shift was Thu at $33.33/hr.'], watch: ['DoorDash lagged at $26.67/hr.'], next_week: ['Repeat the Thu block.', 'Add one DoorDash dinner.'] };
    await wctx.route('https://api.anthropic.com/**', (r) => {
      const req = r.request();
      calls.push(req.postData() ? JSON.parse(req.postData()) : null);
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'msg_w', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: JSON.stringify(reply) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) });
    });
    const wp = await wctx.newPage();
    await wp.goto(base + '/index.html');
    const W = await wp.evaluate(async () => {
      const s = await import('./js/store.js');
      s.clearAll();
      const thisWk = s.isoDate(s.startOfWeek(new Date()));
      const add = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return s.isoDate(d); };
      const L = add(thisWk, -7);
      s.addShift({ platform: 'flex', date: add(L, 1), startTime: '17:30', endTime: '21:00', hours: 3.5, gross: 90, tag: 'Express', notes: 'SECRET-NOTE' });
      s.addShift({ platform: 'doordash', date: add(L, 2), hours: 3, gross: 60, tips: 20, miles: 20 });
      s.addShift({ platform: 'flex', date: add(L, 3), hours: 3, gross: 100, tag: 'Local' });
      s.addShift({ platform: 'doordash', date: add(L, 4), hours: 2, gross: 30, tips: 5 });
      s.addExpense({ date: add(L, 2), category: 'Tolls', amount: 12, note: 'SECRET-EXPENSE' });
      s.addIncome({ date: add(L, 5), source: 'Studio', payType: 'flat', amount: 250 });
      const { buildDigest } = await import('./js/plugins/weekly-summary.js');
      const d = buildDigest(s, L, s.todayISO());
      return { L, thisWk, digest: d, json: JSON.stringify(d) };
    });
    const dg = W.digest;
    ok(dg.totals.shifts === 4 && dg.totals.gig_income === 305 && dg.totals.other_income === 250 && dg.by_platform.flex.income === 190 && dg.by_platform.doordash.shifts === 2 && dg.week_complete === true, 'digest: 4 shifts, $305 gig + $250 other income, per-platform split, week complete');
    ok(dg.best_shifts[0].per_hour === 33.33 && dg.worst_shifts[0].per_hour === 17.5 && dg.previous_weeks.length === 4 && dg.flex_by_block_type.length === 2 && dg.expenses_by_category.Tolls === 12, 'digest: best/worst shift $/hr, four previous weeks, Flex block types, expenses by category');
    ok(!/SECRET|Studio/.test(W.json), 'digest leaves out notes and income-source names');

    await wp.locator('.tab[data-view=trends]').click();
    ok(await wp.locator('[data-plugin=weekly-summary]').count() === 0, 'no key → no Claude card on Trends');
    await wp.evaluate(() => localStorage.setItem('gigtracker.anthropicKey', 'sk-ant-test'));
    await wp.reload();
    await wp.locator('.tab[data-view=trends]').click();
    const card = wp.locator('#view-trends > [data-plugin=weekly-summary]');
    ok(await card.count() === 1 && /Generate summary/.test(await card.innerText()), 'with a key: Weekly summary card on Trends with a Generate button (no call yet)');
    ok(calls.length === 0, 'nothing is sent until you tap Generate');
    await card.locator('[data-ws-week=last]').click();
    await card.locator('[data-ws-go]').click();
    await wp.waitForSelector('#view-trends .ws-headline', { timeout: 30000 });
    ok(calls.length === 1 && calls[0].output_config.effort === 'medium' && calls[0].output_config.format.type === 'json_schema' && calls[0].model === 'claude-opus-5-5', 'one request: structured JSON, medium effort');
    const sent = calls[0].messages[0].content.at(-1).text;
    ok(sent.includes('"gig_income":305') && !/SECRET|Studio/.test(JSON.stringify(calls[0])), 'sent the week\'s digest — and no notes or income source names');
    const txt = await card.innerText();
    ok(/solid week/.test(txt) && /On track/.test(txt) && /Best shift was Thu/.test(txt) && /DoorDash lagged/.test(txt) && /Add one DoorDash dinner/.test(txt), 'summary rendered: headline, verdict, what happened, watch, next week');
    await wp.reload();
    await wp.locator('.tab[data-view=trends]').click();
    await wp.locator('[data-plugin=weekly-summary] [data-ws-week=last]').click();
    ok(/solid week/.test(await wp.locator('[data-plugin=weekly-summary]').innerText()) && calls.length === 1, 'saved on this device: reopening shows it again without another call');
    await wp.evaluate(async (L) => { const s = await import('./js/store.js'); const d = new Date(L + 'T00:00:00'); d.setDate(d.getDate() + 6); s.addShift({ platform: 'flex', date: s.isoDate(d), hours: 2, gross: 55 }); }, W.L);
    await wp.reload();
    await wp.locator('.tab[data-view=trends]').click();
    await wp.locator('[data-plugin=weekly-summary] [data-ws-week=last]').click();
    ok(/numbers have changed/.test(await wp.locator('[data-plugin=weekly-summary]').innerText()) && /Update summary/.test(await wp.locator('[data-plugin=weekly-summary]').innerText()), 'logging more later marks the saved summary as out of date');

    await wp.locator('.tab[data-view=settings]').click();
    ok(await wp.locator('#claude-features .cf-row').count() === 1 && /Weekly summary/.test(await wp.locator('#claude-features').innerText()), 'Settings lists the Claude feature');
    await wp.locator('#claude-features input[data-feature=weekly-summary]').uncheck();
    await wp.locator('.tab[data-view=trends]').click();
    ok(await wp.locator('[data-plugin=weekly-summary]').count() === 0, 'switching Weekly summary off removes the card');
    await wctx.close();
  }

  console.log('\n26) No sideways spill on small phones (incl. iOS-wide date/time inputs)');
  {
    const narrow = await newCtx({ width: 320, height: 700 }).then((c) => c.newPage());
    await narrow.goto(base + '/index.html');
    // Clip guard off so real overflow shows; mimic iOS's wide intrinsic
    // date/time inputs at UA-level (zero) specificity.
    await narrow.addStyleTag({ content: 'html,body{overflow-x:visible!important} :where(input[type=date],input[type=time]){min-width:360px}' });
    const spills = [];
    for (const [view, sub] of [['dashboard'], ['goals'], ['log', 'shift'], ['log', 'plan'], ['log', 'expense'], ['trends'], ['settings']]) {
      await narrow.locator(`.tab[data-view=${view}]`).click();
      if (sub) await narrow.locator(`#log-segmented .seg[data-log=${sub}]`).click();
      await narrow.waitForTimeout(80);
      const w = await narrow.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (w > 0) spills.push(`${view}${sub ? '/' + sub : ''} +${w}px`);
    }
    ok(spills.length === 0, 'every screen fits 320 px wide' + (spills.length ? ': ' + spills.join(', ') : ''));
    await narrow.close();
  }

  console.log('\n27) Plan desk analytics: hourly pay, estimates, suggestions, copy week');
  const an = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    // A fixed Monday so weekdays are known. Mon 2026-09-07 … Sun 2026-09-13.
    const now = '2026-09-30';
    s.addShift({ platform: 'doordash', date: '2026-09-21', startTime: '17:00', endTime: '19:00', hours: 2, gross: 60, miles: 20 });       // Mon: $30/hr
    s.addShift({ platform: 'doordash', date: '2026-09-28', startTime: '17:00', endTime: '18:00', hours: 1, gross: 40, miles: 10 });       // Mon 17h: +$40/1h
    s.addShift({ platform: 'flex', date: '2026-09-22', startTime: '23:00', endTime: '01:00', hours: 2, gross: 50, miles: 0 });            // Tue 23h → Wed 00h
    s.addShift({ platform: 'flex', date: '2026-09-23', hours: 3, gross: 90 });                                                           // untimed
    const heat = s.hourlyHeat({ platform: 'all', days: 90 }, now);
    const net = s.hourlyHeat({ platform: 'doordash', days: 90, net: true }, now);
    const flexOnly = s.hourlyHeat({ platform: 'flex', days: 90 }, now);
    const estDash = s.estimateFor({ startTime: '17:00', endTime: '19:00', platform: 'doordash' });
    const estFlex = s.estimateFor({ startTime: '22:00', endTime: '01:30', platform: 'flex' });
    return {
      mon17: heat.cells[1][17], mon18: heat.cells[1][18], tue23: heat.cells[2][23], wed0: heat.cells[3][0],
      timed: heat.timed, total: heat.total, netMon18: net.cells[1][18].rate, flexMon17: flexOnly.cells[1][17].rate,
      estDash, estFlex,
    };
  });
  ok(Math.abs(an.mon17.rate - 35) < 0.01 && an.mon17.shifts === 2, 'heat: Mon 17h = ($30 + $40) over 2 h = $35/hr from 2 shifts');
  ok(Math.abs(an.mon18.rate - 30) < 0.01, 'heat: pay is spread evenly over the hours worked (Mon 18h = $30/hr)');
  ok(Math.abs(an.tue23.rate - 25) < 0.01 && Math.abs(an.wed0.rate - 25) < 0.01, 'heat: an overnight shift spills into the next weekday');
  ok(an.timed === 3 && an.total === 4, 'coverage: 3 of 4 shifts have clock times');
  ok(Math.abs(an.netMon18 - (30 - 10 * 0.7)) < 0.01, 'net heat takes off miles × IRS rate (Mon 18h $30 − $7 = $23/hr)');
  ok(an.flexMon17 === null, 'platform filter: no Flex history on Mon 17h');
  ok(an.estFlex.estimate === 92.75 && an.estFlex.rate === 26.5 && an.estDash.estimate === 0, 'estimateFor: Flex 3.5 h at the standard $26.50 = $92.75 (overnight ok); DoorDash none');
  {
    const mctx = await newCtx({ width: 390, height: 800 });
    const mp = await mctx.newPage();
    await mp.goto(base + '/index.html');
    const mig = await mp.evaluate(async () => {
      const s = await import('./js/store.js');
      s.clearAll();
      const t = s.todayISO(), old = '2026-10-01T00:00:00.000Z';
      const tom = s.isoDate(new Date(Date.now() + 86400000)), yest = s.isoDate(new Date(Date.now() - 86400000));
      const up = s.addPlan({ date: tom, platform: 'flex', startTime: '09:00', endTime: '12:30', estimate: 71, createdAt: old });
      const past = s.addPlan({ date: yest, platform: 'flex', startTime: '09:00', endTime: '12:00', estimate: 60, createdAt: old });
      const dash = s.addPlan({ date: tom, platform: 'doordash', startTime: '17:00', endTime: '20:00', estimate: 97, createdAt: old });
      const n = s.migrateFlexRate(t), again = s.migrateFlexRate(t);
      const get = (id) => s.getPlans().find((p) => p.id === id).estimate;
      return { n, again, up: get(up.id), past: get(past.id), dash: get(dash.id) };
    });
    ok(mig.n === 1 && mig.up === 92.75 && mig.past === 60 && mig.dash === 97 && mig.again === 0, 'one-time re-price: upcoming Flex plan $71 → $92.75; past and DoorDash plans untouched; runs once');
    await mctx.close();
  }

  const sg = await page.evaluate(async () => {
    const s = await import('./js/store.js');
    s.clearAll();
    // 6 weeks of Mon–Sun history: DoorDash dinners pay best, Flex mornings OK.
    const day = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return s.isoDate(d); };
    for (let n = 0; n < 45; n++) { // through Wed 9/30 ("today")
      const date = day('2026-08-17', n);
      s.addShift({ platform: 'doordash', date, startTime: '17:00', endTime: '21:00', hours: 4, gross: 140 });
      s.addShift({ platform: 'flex', date, startTime: '06:00', endTime: '09:00', hours: 3, gross: 75 });
    }
    const now = '2026-09-30'; // Wed
    const week = '2026-09-28';
    s.addPlan({ date: '2026-10-01', platform: 'doordash', startTime: '17:00', endTime: '21:00', estimate: 140 }); // Thu dinner already planned
    const sug = s.suggestSlots(week, { nowISO: now, nowMin: 12 * 60 });
    const dw = s.deskWeek(week, now);
    // Copy this week into next week, then again (second time everything overlaps).
    const first = s.copyWeekPlans(week, '2026-10-05');
    const again = s.copyWeekPlans(week, '2026-10-05');
    const next = s.getPlans().filter((p) => p.date >= '2026-10-05' && p.date <= '2026-10-11');
    return {
      sug: sug.map((x) => ({ date: x.date, t: x.startTime + '-' + x.endTime, p: x.platform, est: x.estimate, free: x.freeDay })),
      dw: { goal: dw.goal, earned: dw.earned, planned: dw.planned, metOn: dw.metOn, hours: dw.hours },
      first: first.length, again: again.length, nextKinds: [...new Set(next.map((p) => p.platform))].sort(), nextTimes: next.map((p) => p.date + ' ' + p.startTime).sort(),
    };
  });
  ok(sg.sug.length > 0 && sg.sug.every((x) => x.date >= '2026-09-30'), `suggestions only from today on (${sg.sug.length})`);
  ok(sg.sug[0].p === 'doordash' && /^17:00-2[01]:00$/.test(sg.sug[0].t), `best suggestion is a DoorDash dinner (${sg.sug[0].date} ${sg.sug[0].t})`);
  ok(!sg.sug.some((x) => x.date === '2026-10-01' && x.t.startsWith('17')), 'no suggestion on top of the already-planned Thu dinner');
  ok(!sg.sug.some((x) => x.date === '2026-09-30' && Number(x.t.slice(0, 2)) < 13), 'today: nothing before now (+30 min)');
  ok(sg.sug.every((x) => x.free === !['2026-09-30', '2026-10-01'].includes(x.date)), 'days with nothing on them are flagged as free days');
  ok(sg.dw.goal > 0 && sg.dw.planned === 140 && sg.dw.earned === 3 * 215, `deskWeek: earned ${sg.dw.earned} + planned ${sg.dw.planned} vs goal ${sg.dw.goal}`);
  ok(sg.first > 0 && sg.again === 0, `copy last week: ${sg.first} blocks copied, re-copy skips overlaps`);
  ok(sg.nextKinds.join(',') === 'doordash,flex' && sg.nextTimes.includes('2026-10-05 06:00') && sg.nextTimes.includes('2026-10-08 17:00'), 'copy brings timed shifts as plans + open plans, same weekday & time');

  console.log('\n28) Planning desk UI (desktop): drag, keys, suggestions, undo');
  {
    const dctx = await newCtx({ width: 1440, height: 1000 });
    const desk = await dctx.newPage();
    const derr = [];
    desk.on('pageerror', (e) => derr.push(e.message));
    await desk.goto(base + '/index.html');
    await desk.evaluate(async () => {
      const s = await import('./js/store.js');
      s.clearAll();
      const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return s.isoDate(d); };
      for (let n = -42; n < 0; n++) {
        s.addShift({ platform: 'doordash', date: day(n), startTime: '17:00', endTime: '21:00', hours: 4, gross: 130 });
        s.addShift({ platform: 'flex', date: day(n), startTime: '06:00', endTime: '09:30', hours: 3.5, gross: 90, tag: 'Express' });
      }
    });
    await desk.reload();
    await desk.locator('.snav[data-view=desk]').click();
    await desk.waitForTimeout(150);
    ok(await desk.locator('#view-desk.active').count() === 1 && await desk.locator('#screen-title').innerText() === 'Plan desk', 'the sidebar opens the plan desk');
    ok(await desk.locator('.dcol').count() === 7, 'week of 7 columns');
    const align = await desk.evaluate(() => {
      const heads = [...document.querySelectorAll('.d-head')], cols = [...document.querySelectorAll('.dcol')];
      const sc = document.querySelector('.desk-scroll');
      return { off: Math.max(...cols.map((c, i) => Math.abs(c.getBoundingClientRect().left - heads[i].getBoundingClientRect().left) + Math.abs(c.getBoundingClientRect().width - heads[i].getBoundingClientRect().width))), scroll: sc.scrollWidth - sc.clientWidth };
    });
    ok(align.off < 1 && align.scroll === 0, `day heads line up with their columns (off by ${align.off.toFixed(1)} px) and all 7 days fit without scrolling`);
    await desk.keyboard.press('ArrowRight'); // next week: every day is in the future
    await desk.waitForTimeout(100);
    ok(/Next week/.test(await desk.locator('#desk-week-sub').innerText()), '→ moves to next week');
    const plans = () => desk.evaluate(async () => (await import('./js/store.js')).getPlans().map((p) => ({ id: p.id, date: p.date, s: p.startTime, e: p.endTime, est: p.estimate, plat: p.platform })));
    const colBox = async (i) => desk.locator('.dcol').nth(i).boundingBox();
    const yAt = (box, min) => box.y + ((min / 60) - 6) * 32;

    // Drag-create on Tuesday 17:00 → 20:00 (DoorDash pays best there).
    let b = await colBox(1);
    await desk.mouse.move(b.x + b.width / 2, yAt(b, 17 * 60) + 2);
    await desk.mouse.down();
    await desk.mouse.move(b.x + b.width / 2, yAt(b, 18 * 60), { steps: 4 });
    ok(await desk.locator('.d-tip').count() === 1 && /17:00–18:00/.test(await desk.locator('.d-tip').innerText()) && !/est/.test(await desk.locator('.d-tip').innerText()), 'dragging shows a live time tip (no estimate for DoorDash)');
    await desk.mouse.move(b.x + b.width / 2, yAt(b, 20 * 60), { steps: 4 });
    await desk.mouse.up();
    await desk.waitForTimeout(150);
    let ps = await plans();
    ok(ps.length === 1 && ps[0].s === '17:00' && ps[0].e === '20:00' && ps[0].plat === 'doordash' && ps[0].est === 0, `drag-create: Tue 17:00–20:00 DoorDash, no estimate from history (${JSON.stringify(ps[0])})`);
    ok(await desk.locator('#desk-inspector .di-when').count() === 1 && /17:00–20:00/.test(await desk.locator('#desk-inspector').innerText()), 'new block is selected in the inspector');

    // Move it to Thursday 18:00 by its body.
    const blk = desk.locator(`.dblk[data-id="${ps[0].id}"]`);
    let bb = await blk.boundingBox();
    const b3 = await colBox(3);
    await desk.mouse.move(bb.x + bb.width / 2, bb.y + 10);
    await desk.mouse.down();
    await desk.mouse.move(b3.x + b3.width / 2, bb.y + 10 + 32, { steps: 6 });
    await desk.mouse.up();
    await desk.waitForTimeout(150);
    ps = await plans();
    const thu = await desk.locator('.dcol').nth(3).getAttribute('data-date');
    ok(ps[0].date === thu && ps[0].s === '18:00' && ps[0].e === '21:00', `move: now ${ps[0].date} ${ps[0].s}–${ps[0].e}`);

    // Resize from the bottom edge to 22:00.
    bb = await desk.locator(`.dblk[data-id="${ps[0].id}"]`).boundingBox();
    await desk.mouse.move(bb.x + bb.width / 2, bb.y + bb.height - 2);
    await desk.mouse.down();
    await desk.mouse.move(bb.x + bb.width / 2, yAt(b3, 22 * 60), { steps: 5 });
    await desk.mouse.up();
    await desk.waitForTimeout(150);
    ps = await plans();
    ok(ps[0].e === '22:00' && ps[0].est === 0, `resize: ends 22:00 (still no estimate: $${ps[0].est})`);

    // Inspector: a typed estimate sticks.
    await desk.fill('#di-est', '150');
    await desk.locator('#di-est').press('Tab');
    await desk.waitForTimeout(100);
    ok((await plans())[0].est === 150, 'inspector edits the estimate');

    // Overlap: another block on Thursday 19:00–20:00 → both get the warning.
    const ovId = await desk.evaluate(async (date) => (await import('./js/store.js')).addPlan({ date, platform: 'flex', startTime: '19:00', endTime: '20:00', estimate: 30 }).id, thu);
    await desk.waitForTimeout(120);
    ok(await desk.locator('.dblk.warn').count() === 2, 'overlapping blocks sit side by side with a warning outline');
    await desk.evaluate(async (id) => (await import('./js/store.js')).deletePlan(id), ovId);
    await desk.waitForTimeout(80);

    // Undo twice: the estimate edit, then the resize.
    await desk.keyboard.press('Control+z'); await desk.waitForTimeout(80);
    await desk.keyboard.press('Control+z'); await desk.waitForTimeout(80);
    ps = await plans();
    ok(ps.length === 1 && ps[0].e === '21:00' && ps[0].est !== 150, `⌘Z undoes the last two changes (back to ${ps[0].s}–${ps[0].e}, $${ps[0].est})`);

    // Suggestions: add the top one.
    const before = ps.length;
    ok(await desk.locator('#desk-sugg .d-sugg').count() > 0, 'fill-the-gap lists suggestions');
    await desk.locator('#desk-sugg .d-sugg').first().hover();
    ok(await desk.locator('.d-ghost.pv').count() === 1 && /This brings the week to/.test(await desk.locator('#desk-gap-line').innerText()), 'hovering a suggestion previews it on the grid + new total');
    await desk.locator('#desk-sugg [data-add]').first().click();
    await desk.waitForTimeout(150);
    ok((await plans()).length === before + 1, '+ Add puts the suggestion on the plan');

    // Keys: N adds a block, Delete removes the selected one, ⌘D duplicates.
    const n0 = (await plans()).length;
    await desk.keyboard.press('n'); await desk.waitForTimeout(120);
    ok((await plans()).length === n0 + 1, 'N adds a 3-hour block at the next free slot');
    await desk.keyboard.press('Control+d'); await desk.waitForTimeout(120);
    ok((await plans()).length === n0 + 2, '⌘D duplicates the selected block');
    await desk.keyboard.press('Delete'); await desk.waitForTimeout(120);
    ok((await plans()).length === n0 + 1, 'Delete removes the selected block');

    // Copy last week into the week after.
    await desk.keyboard.press('ArrowRight'); await desk.waitForTimeout(100);
    await desk.locator('#desk-copy').click(); await desk.waitForTimeout(150);
    ok(await desk.locator('.dblk.k-plan').count() >= 3, 'copy last week fills the next week');

    ok(derr.length === 0, 'desk: no page errors' + (derr.length ? ': ' + derr.join(' | ') : ''));
    await dctx.close();

  }

  ok(errors.length === 0, 'no console/page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
} catch (e) {
  console.error('TEST CRASH:', e);
  fails.push('crash: ' + e.message);
} finally {
  await browser.close();
  server.close();
}

console.log('\n' + (fails.length ? `FAILED (${fails.length}):\n- ` + fails.join('\n- ') : 'ALL PASSED ✓'));
process.exit(fails.length ? 1 : 0);
