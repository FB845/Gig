// Two-device cloud-sync test against the Firebase emulators (no real project).
//
//   npm i -g firebase-tools        # once (needs Java 11+)
//   node scripts/sync-test.mjs     # starts the auth + firestore emulators itself
//
// FIREBASE_BIN can point at a firebase CLI binary if it isn't on PATH.
// "desktop" and "phone" are separate browser profiles (separate localStorage /
// IndexedDB), like two real devices signed into the same account.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { CHROME } from './browser.mjs';
import { appsScript } from './fake-apps-script.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2' };
const FIREBASE = process.env.FIREBASE_BIN || 'firebase';
const PROJECT = 'demo-gig';
const EMU = 'localhost:9099,localhost:8080';
const CONFIG = { apiKey: 'demo-key', authDomain: `${PROJECT}.firebaseapp.com`, projectId: PROJECT, appId: 'demo-app' };

const fails = [];
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) fails.push(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- emulators ----
const emu = spawn(FIREBASE, ['emulators:start', '--only', 'auth,firestore', '--project', PROJECT], { cwd: path.join(root, 'firebase'), stdio: ['ignore', 'pipe', 'pipe'] });
let emuLog = '';
emu.stdout.on('data', (d) => { emuLog += d; });
emu.stderr.on('data', (d) => { emuLog += d; });
for (let i = 0; i < 120 && emu.exitCode === null && !/All emulators ready/.test(emuLog); i++) await sleep(500);
if (!/All emulators ready/.test(emuLog)) { console.error(emuLog); emu.kill(); process.exit(1); }
await fetch(`http://localhost:8080/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`http://localhost:9099/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });

// ---- app server ----
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(root, p);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch({ executablePath: CHROME });
const errors = [];

// The Firebase SDK comes from gstatic. Fetch it with curl (which honours any
// HTTPS proxy) into a local cache and serve it to the browser from there.
const SDK_CACHE = path.join(os.tmpdir(), 'gig-firebase-sdk');
fs.mkdirSync(SDK_CACHE, { recursive: true });
async function serveSDK(route) {
  const url = route.request().url();
  const file = path.join(SDK_CACHE, url.replace(/[^a-z0-9.]+/gi, '_').slice(0, 200));
  try {
    if (!fs.existsSync(file)) {
      const type = execFileSync('curl', ['-sSfL', '-o', file, '-w', '%{content_type}', url]).toString();
      fs.writeFileSync(file + '.type', type || 'text/javascript');
    }
    await route.fulfill({ status: 200, contentType: fs.readFileSync(file + '.type', 'utf8'), body: fs.readFileSync(file) });
  } catch { await route.abort(); }
}

async function device(name, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  await ctx.route(/^https:\/\/(www\.gstatic\.com|apis\.google\.com)\//, serveSDK);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if ((m.type() === 'warning' || m.type() === 'error') && !/INTERNET_DISCONNECTED|transport errored|Service Worker registration blocked|Could not reach Cloud Firestore/.test(t)) console.log(`    [${name} ${m.type()}] ${t.slice(0, 200)}`);
  });
  await page.goto(base + '/index.html');
  await page.evaluate(({ cfg, emu }) => {
    localStorage.setItem('gigtracker.sync', JSON.stringify({ config: cfg }));
    localStorage.setItem('gigtracker.syncEmulator', emu);
  }, { cfg: CONFIG, emu: EMU });
  await page.reload({ waitUntil: 'networkidle' });
  return { name, ctx, page, s: (fn, arg) => page.evaluate(async ({ fn, arg }) => { const s = await import('./js/store.js'); return new Function('s', 'arg', `return (${fn})(s, arg)`)(s, arg); }, { fn: fn.toString(), arg }) };
}
const state = (d) => d.page.evaluate(async () => (await import('./js/sync.js')).getSyncState());
async function waitFor(d, fn, arg, label, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await d.s(fn, arg)) return true; await sleep(150); }
  console.log(`    (timed out waiting: ${label})`); return false;
}
async function signIn(d, which) {
  await d.page.locator('.tab[data-view=settings]:visible, .snav[data-view=settings]:visible').first().click();
  await d.page.locator('#sync-email-toggle').click();
  await d.page.fill('#sync-email', 'driver@example.com');
  await d.page.fill('#sync-pass', 'hunter22');
  await d.page.locator(which === 'up' ? '#sync-signup' : '#sync-signin').click();
  for (let i = 0; i < 60; i++) { const st = await state(d); if (st.signedIn && st.status === 'synced') return st; await sleep(200); }
  return state(d);
}
const shiftIds = (s) => s.getShifts().map((x) => x.id).sort();

try {
  console.log('\n1) Desktop signs up and uploads its data');
  const desk = await device('desktop', 1280);
  await desk.s((s) => {
    s.addShift({ platform: 'flex', date: '2026-10-01', hours: 3.5, gross: 84, miles: 30, tag: 'Express', mpg: 25 });
    s.addShift({ platform: 'doordash', date: '2026-10-02', hours: 4, gross: 110, tips: 20, miles: 40, mpg: 25 });
    s.addPlan({ date: '2026-10-07', platform: 'flex', startTime: '08:00', endTime: '11:30', estimate: 88 });
    s.updateSettings({ fuelPrice: 3.89 });
  });
  const st1 = await signIn(desk, 'up');
  ok(st1.signedIn && st1.status === 'synced', `desktop signed in + synced (${st1.status}${st1.error ? ': ' + st1.error : ''})`);
  const docs = await (await fetch(`http://localhost:8080/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`, {
    method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'records', allDescendants: true }] } }),
  })).json();
  const kinds = docs.filter((d) => d.document).map((d) => d.document.name.split('/').pop().split('~')[0]);
  ok(kinds.filter((k) => k === 'shifts').length === 2 && kinds.includes('plans') && kinds.includes('settings') && kinds.includes('expenses'),
    `one cloud doc per record (${kinds.length}: ${[...new Set(kinds)].join(', ')})`);

  console.log('\n2) Phone (with its own earlier shift) signs in → union, cloud settings kept');
  const phone = await device('phone', 390);
  await phone.s((s) => s.addShift({ platform: 'doordash', date: '2026-09-30', hours: 2, gross: 45, miles: 12, mpg: 25 }));
  const st2 = await signIn(phone, 'in');
  ok(st2.signedIn && st2.status === 'synced', `phone signed in + synced (${st2.status}${st2.error ? ': ' + st2.error : ''})`);
  ok(await waitFor(phone, (s) => s.getShifts().length === 3 && s.getPlans().length === 1, null, 'phone union'), 'phone has desktop\'s 2 shifts + plan, and kept its own shift');
  ok(await phone.s((s) => s.getSettings().fuelPrice) === 3.89, 'phone took desktop\'s settings (fuel $3.89), not its defaults');
  ok(await waitFor(desk, (s) => s.getShifts().length === 3, null, 'desktop gets phone shift'), 'desktop received the phone\'s earlier shift');

  console.log('\n3) Live: plan on desktop → appears on phone');
  await desk.s((s) => s.addPlan({ date: '2026-10-08', platform: 'doordash', startTime: '17:00', endTime: '21:00', estimate: 120, note: 'dinner rush' }));
  ok(await waitFor(phone, (s) => s.getPlans().some((p) => p.note === 'dinner rush'), null, 'plan live'), 'new desktop plan shows up on the phone');

  console.log('\n3b) Savings goals and milestones sync through their own collection');
  await phone.s((s) => {
    const g = s.addSaving({ name: 'Rainy day', target: 3000 });
    s.addDeposit({ goalId: g.id, amount: 250 });
    s.addMilestone({ title: 'Show the prototype', date: '2027-03-15', group: 'Studio', link: 'm_proto' });
  });
  ok(await waitFor(desk, (s) => s.getSavings()[0]?.saved === 250 && s.getMilestones()[0]?.link === 'm_proto', null, 'summit'), 'phone savings and milestone reach the desktop');
  await desk.s((s) => s.setMilestoneDone(s.getMilestones()[0].id, true));
  ok(await waitFor(phone, (s) => s.getMilestones()[0].done, null, 'milestone done'), 'ticking it on the desktop ticks it on the phone');
  const listOf = async (col) => (await (await fetch(`http://localhost:8080/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`, {
    method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: col, allDescendants: true }] } }),
  })).json()).filter((d) => d.document).map((d) => d.document.name.split('/').pop().split('~')[0]);
  const inRecords = await listOf('records'), inSummit = await listOf('summit');
  ok(!inRecords.some((k) => /savings|deposits|milestones/.test(k)) && ['savings', 'deposits', 'milestones'].every((k) => inSummit.includes(k)), `an older app never sees them: records hold ${[...new Set(inRecords)].join(', ')}; summit holds ${[...new Set(inSummit)].join(', ')}`);

  console.log('\n4) Same moment, different records: both edits survive');
  const [s1, s2] = await desk.s((s) => s.getShifts().filter((x) => x.date >= '2026-10-01').map((x) => x.id).sort());
  await Promise.all([
    desk.s((s, id) => s.updateShift(id, { gross: 99 }), s1),
    phone.s((s, id) => s.updateShift(id, { notes: 'long wait at store' }), s2),
  ]);
  const both = (s, a) => { const x = s.getShifts(); return x.find((r) => r.id === a[0])?.gross === 99 && x.find((r) => r.id === a[1])?.notes === 'long wait at store'; };
  ok(await waitFor(desk, both, [s1, s2], 'desk both') && await waitFor(phone, both, [s1, s2], 'phone both'), 'desktop edit + phone edit both present on both devices');

  console.log('\n5) Delete on phone → gone on desktop (and stays gone)');
  const planId = await phone.s((s) => s.getPlans().find((p) => p.note === 'dinner rush').id);
  await phone.s((s, id) => s.deletePlan(id), planId);
  ok(await waitFor(desk, (s, id) => !s.getPlans().some((p) => p.id === id), planId, 'delete'), 'deleted plan disappears on desktop');

  console.log('\n6) Phone offline: edits on both sides merge when it reconnects');
  await phone.ctx.setOffline(true);
  await phone.s((s) => s.addExpense({ date: '2026-10-03', category: 'Tolls', amount: 6.5, note: 'bridge' }));
  await desk.s((s) => s.addExpense({ date: '2026-10-03', category: 'Phone', amount: 20, note: 'plan' }));
  await sleep(1500);
  ok(!(await desk.s((s) => s.getExpenses().some((e) => e.note === 'bridge'))), 'while offline, desktop doesn\'t have the phone\'s toll yet');
  await phone.ctx.setOffline(false);
  await phone.page.evaluate(() => window.dispatchEvent(new Event('online')));
  const hasBoth = (s) => { const e = s.getExpenses(); return e.some((x) => x.note === 'bridge') && e.some((x) => x.note === 'plan' && x.category === 'Phone'); };
  ok(await waitFor(desk, hasBoth, null, 'desk offline merge', 20000) && await waitFor(phone, hasBoth, null, 'phone offline merge', 20000), 'after reconnecting, both devices have both expenses');

  console.log('\n7) Settings change syncs; reload keeps everything without re-uploading');
  await phone.s((s) => s.updateSettings({ mpg: 31 }));
  ok(await waitFor(desk, (s) => s.getSettings().mpg === 31, null, 'mpg'), 'phone MPG change reaches desktop');
  await sleep(800);
  const before = await desk.s((s) => ({ shifts: s.getShifts().length, plans: s.getPlans().length, expenses: s.getExpenses().length }));
  let writes = 0;
  desk.page.on('request', (r) => { if (/Write\/channel|commit/.test(r.url()) && r.method() === 'POST') writes++; });
  await desk.page.reload({ waitUntil: 'load' }); // Firestore keeps a stream open, so never "networkidle"
  for (let i = 0; i < 40 && !(await state(desk)).signedIn; i++) await sleep(200);
  await sleep(2500);
  const after = await desk.s((s) => ({ shifts: s.getShifts().length, plans: s.getPlans().length, expenses: s.getExpenses().length }));
  ok(JSON.stringify(before) === JSON.stringify(after) && (await state(desk)).signedIn, `desktop reload: still signed in, same data (${JSON.stringify(after)})`);
  ok(writes === 0, `no records re-uploaded on reload (${writes} write requests)`);
  await desk.s((s) => s.addExpense({ date: '2026-10-04', category: 'Parking', amount: 4, note: 'control' }));
  for (let i = 0; i < 30 && writes === 0; i++) await sleep(200);
  ok(writes > 0, `(control) a real edit after reload IS uploaded — the write counter works (${writes})`);
  ok(await waitFor(phone, (s) => s.getExpenses().some((e) => e.note === 'control'), null, 'control'), 'post-reload edit reaches the phone');

  console.log('\n8) Security rules: another account can\'t read or write this one');
  const emuAccounts = await (await fetch(`http://localhost:9099/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: '{}' })).json();
  const ownerUid = emuAccounts.userInfo.find((u) => u.email === 'driver@example.com').localId;
  const intruder = await (await fetch('http://localhost:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'other@example.com', password: 'hunter22', returnSecureToken: true }) })).json();
  const asIntruder = { Authorization: `Bearer ${intruder.idToken}`, 'Content-Type': 'application/json' };
  const fsBase = `http://localhost:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
  const rd = await fetch(`${fsBase}/users/${ownerUid}/records`, { headers: asIntruder });
  const wr = await fetch(`${fsBase}/users/${ownerUid}/records?documentId=shifts~evil`, { method: 'POST', headers: asIntruder, body: JSON.stringify({ fields: { col: { stringValue: 'shifts' } } }) });
  const own = await fetch(`${fsBase}/users/${intruder.localId}/records`, { headers: asIntruder });
  ok(rd.status === 403 && wr.status === 403, `other account: read ${rd.status}, write ${wr.status} (403 = denied)`);
  ok(own.status === 200, `…but it can use its own space (${own.status})`);

  // SKIP_GOOGLE=1 where apis.google.com can't be reached: the popup needs it.
  if (!process.env.SKIP_GOOGLE) {
  console.log('\n9) Google sign-in (emulator popup) on a third device');
  const lap = await device('laptop', 1280);
  await lap.page.locator('.snav[data-view=settings]').click();
  if (process.env.SHOTS) await lap.page.locator('#sync-card').screenshot({ path: `${process.env.SHOTS}/sync-signin.png` });
  const [popup] = await Promise.all([lap.page.waitForEvent('popup'), lap.page.locator('#sync-google').click()]);
  await popup.waitForLoadState();
  await popup.getByText('Add new account').click();
  await popup.locator('#email-input').fill('driver.google@example.com');
  await popup.locator('#sign-in').click();
  let gst = await state(lap);
  for (let i = 0; i < 50 && !(gst.signedIn && gst.status === 'synced'); i++) { await sleep(200); gst = await state(lap); }
  ok(gst.signedIn && gst.status === 'synced' && gst.email === 'driver.google@example.com', `Google popup sign-in works (${gst.email || gst.error || gst.status})`);
  ok(await lap.page.locator('#sync-account:not(.hidden)').count() === 1 && /driver\.google/.test(await lap.page.locator('#sync-account-email').innerText()), 'Settings shows the signed-in account');
  }

  if (process.env.SHOTS) {
    await phone.page.locator('.tab[data-view=settings]').click(); await sleep(300);
    await phone.page.locator('#sync-card').screenshot({ path: `${process.env.SHOTS}/sync-signedin.png` });
  }

  console.log('\n11) Raycast extension client (Node, same records) with the app\'s connection key');
  {
    execFileSync('node', [path.join(root, 'raycast/scripts/copy-core.mjs')]);
    const { createCloud, parseKey } = await import(path.join(root, 'raycast/src/lib/cloud.js'));
    const key = await desk.page.evaluate(async () => (await import('./js/sync.js')).getConnectionKey());
    ok(/^gt1\./.test(key || '') && parseKey(key).projectId === PROJECT && parseKey(key).email === 'driver@example.com', 'app hands out a gt1. connection key for this account');
    let bad = '';
    try { parseKey('nope'); } catch (e) { bad = e.message; }
    ok(/copy it from the app/.test(bad), 'a wrong key gets a helpful message');
    const mem = new Map();
    const storage = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); } };
    const cloud = createCloud({ key, storage, endpoints: { auth: 'http://localhost:9099', firestore: 'http://localhost:8080' } });
    const first = await cloud.pull();
    const deskShifts = await desk.s(shiftIds);
    ok(first.changed > 0 && JSON.stringify(cloud.store.getShifts().map((x) => x.id).sort()) === JSON.stringify(deskShifts), `Raycast pulls the same shifts as the desktop (${deskShifts.length})`);
    ok(cloud.store.getSettings().mpg === 31 && cloud.store.getSettings().fuelPrice === 3.89, 'and the same settings (MPG 31, fuel $3.89)');
    const wk = cloud.store.weeklyGoalStats();
    ok(wk.goal > 0 && typeof wk.earned === 'number', `goal maths run in Raycast (week goal ${wk.goal})`);

    const today = cloud.store.todayISO();
    const { result: rShift, written } = await cloud.mutate((s) => s.addShift({ platform: 'doordash', date: today, startTime: '11:00', endTime: '13:00', hours: 2, gross: 77, miles: 10, mpg: 25, notes: 'from raycast' }));
    ok(written === 2, `Log Shift from Raycast writes the shift + its auto fuel expense (${written} docs)`);
    ok(await waitFor(desk, (s) => s.getShifts().some((x) => x.notes === 'from raycast') && s.getExpenses().some((e) => e.linkedShiftId), null, 'raycast → desktop'), 'the desktop gets it live');
    const { written: w2 } = await cloud.mutate((s) => s.addPlan({ date: today, platform: 'flex', startTime: '18:00', endTime: '21:00', estimate: 90, note: 'raycast plan' }));
    ok(w2 === 1 && await waitFor(phone, (s) => s.getPlans().some((p) => p.note === 'raycast plan'), null, 'plan → phone'), 'Plan Block from Raycast reaches the phone');

    await desk.s((s) => s.updateSettings({ fuelPrice: 4.05 }));
    await sleep(800);
    await cloud.pull();
    ok(cloud.store.getSettings().fuelPrice === 4.05, 'a desktop change shows up on the next Raycast refresh');

    const ms = cloud.store.getMilestones()[0];
    ok(ms && ms.done && cloud.store.getSavings()[0].saved === 250, 'Raycast client sees the savings and milestones too');
    const { written: wm } = await cloud.mutate((s) => s.updateMilestone(ms.id, { done: false, linkDone: false }));
    ok(wm === 1 && await waitFor(phone, (s) => !s.getMilestones()[0].done, null, 'milestone via client'), 'and a change it makes reaches the phone');

    const { written: w3 } = await cloud.mutate((s, ) => s.deleteShift(rShift.id));
    ok(w3 >= 1 && await waitFor(desk, (s, id) => !s.getShifts().some((x) => x.id === id), rShift.id, 'raycast delete'), 'deleting in Raycast deletes everywhere');
    const noop = await cloud.mutate(() => null);
    ok(noop.written === 0, 'an action that changes nothing uploads nothing');

    // A fresh Raycast install with an empty cache must not wipe anything.
    const fresh = createCloud({ key, storage: { get: async () => undefined, set: async () => {} }, endpoints: { auth: 'http://localhost:9099', firestore: 'http://localhost:8080' } });
    const { written: w4 } = await fresh.mutate((s) => s.addExpense({ date: today, category: 'Parking', amount: 3, note: 'fresh raycast' }));
    ok(w4 === 1 && await waitFor(desk, (s) => s.getExpenses().some((e) => e.note === 'fresh raycast') && s.getShifts().length === 3, null, 'fresh'), 'a fresh install syncs first — writes only its own expense, deletes nothing');
  }

  console.log('\n12) Google Calendar export: the script from Settings, against these records');
  {
    await desk.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await desk.page.locator('.snav[data-view=settings]').click();
    await desk.page.locator('#gcal-copy').click();
    await sleep(300);
    if (process.env.SHOTS) await desk.page.locator('#gcal-card').screenshot({ path: `${process.env.SHOTS}/gcal.png` });
    const code = await desk.page.evaluate(() => navigator.clipboard.readText());
    ok(/const KEY = 'gt1\.[\w-]+';/.test(code) && !code.includes('PASTE_YOUR_KEY'), 'Copy script gives the script with this account\'s key');
    // Apps Script fetches synchronously, so curl stands in for UrlFetchApp.
    const fetchSync = (url, o) => {
      const local = url.replace('https://securetoken.googleapis.com', 'http://localhost:9099/securetoken.googleapis.com').replace('https://firestore.googleapis.com', 'http://localhost:8080');
      const args = ['-s', '--noproxy', 'localhost', '-w', '\n%{http_code}', '-X', 'POST', local];
      if (typeof o.payload === 'string') args.push('-H', `Content-Type: ${o.contentType}`, '--data-raw', o.payload);
      else for (const [k, v] of Object.entries(o.payload)) args.push('--data-urlencode', `${k}=${v}`);
      for (const [k, v] of Object.entries(o.headers || {})) args.push('-H', `${k}: ${v}`);
      const res = execFileSync('curl', args).toString(), cut = res.lastIndexOf('\n');
      return { status: Number(res.slice(cut + 1)), body: res.slice(0, cut) };
    };
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const id = await desk.s((s, date) => s.addPlan({ date, platform: 'flex', startTime: '08:00', endTime: '11:30', estimate: 92.75, tag: 'Rapid', note: 'for the calendar' }).id, day(3));
    await waitFor(phone, (s, i) => s.getPlans().some((p) => p.id === i), id, 'plan in the cloud');
    const g = appsScript(code, { fetch: fetchSync });
    const titles = () => g.summit().events.map((e) => e.title).sort();
    g.run('setup');
    ok(titles().includes('Amazon Flex, Rapid') && titles().length === 2, `planned blocks reach the calendar, logged shifts and older plans don't (${titles().join(' / ')})`);
    await phone.s((s, i) => s.deletePlan(i), id);
    await waitFor(desk, (s, i) => !s.getPlans().some((p) => p.id === i), id, 'plan delete');
    g.run('sync');
    ok(!titles().includes('Amazon Flex, Rapid') && titles().length === 1, 'deleting one on the phone takes it off the calendar');
  }

  console.log('\n10) Final state identical on both devices');
  const snapshot = (s) => JSON.stringify({ sh: s.getShifts().map((x) => [x.id, x.gross, x.notes]).sort(), pl: s.getPlans().map((x) => x.id).sort(), ex: s.getExpenses().map((x) => x.id).sort(), set: s.getSettings(), sv: s.getSavings().map((x) => [x.id, x.saved]), ms: s.getMilestones().map((x) => [x.id, x.done]) });
  ok(await desk.s(snapshot) === await phone.s(snapshot), 'desktop and phone data match exactly');
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
} catch (e) {
  console.error('TEST CRASH:', e);
  fails.push('crash: ' + e.message);
} finally {
  await browser.close();
  server.close();
  emu.kill('SIGINT');
}
console.log('\n' + (fails.length ? `FAILED (${fails.length}):\n- ` + fails.join('\n- ') : 'SYNC: ALL PASSED ✓'));
process.exit(fails.length ? 1 : 0);
