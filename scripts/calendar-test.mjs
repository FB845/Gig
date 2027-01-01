// The Google Calendar export (calendar/summit-calendar.js) against a stand-in
// for Apps Script and canned Summit data. scripts/sync-test.mjs runs it against
// the real Firestore emulator.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appsScript } from './fake-apps-script.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'calendar/summit-calendar.js'), 'utf8');
const fails = [];
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) fails.push(msg); };

const keyFor = (email) => 'gt1.' + Buffer.from(JSON.stringify({ v: 1, k: 'api', p: 'demo', r: 'refresh', e: email })).toString('base64url');
const enc = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: v });
const doc = (data, col = 'plans') => ({ document: { fields: { col: { stringValue: col }, deleted: { booleanValue: false }, data: { mapValue: { fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, enc(v)])) } } } } });
const plan = (o) => ({ platform: 'flex', tag: '', estimate: 0, source: '', note: '', skipped: false, startTime: '', endTime: '', ...o });

let plans = [], extra = [], fsStatus = 200, authStatus = 200;
const fetch = (url, o) => {
  if (url.includes('securetoken')) return { status: authStatus, body: JSON.stringify({ id_token: 't', user_id: 'u1' }) };
  const { filters } = JSON.parse(o.payload).structuredQuery.where.compositeFilter;
  const [from, to] = filters.map((f) => f.fieldFilter.value.stringValue);
  return { status: fsStatus, body: JSON.stringify([...plans.filter((p) => p.date >= from && p.date < to).map((p) => doc(p)), ...extra, { readTime: 'x' }]) };
};
const NOW = Date.parse('2027-03-10T20:00:00Z'); // Wed, clocks change on Sun Mar 14
const start = (key = keyFor('a@b.co')) => appsScript(source.replace('PASTE_YOUR_KEY', key), { fetch, now: NOW });
const view = (g) => g.summit().events.map((e) => `${e.title} ${e.start.toISOString()} ${e.end.toISOString()}`).sort();

console.log('\nGoogle Calendar export');
const g = start();
g.main.createEvent('Dentist', new Date('2027-03-11T18:00:00Z'), new Date('2027-03-11T19:00:00Z'));
plans = [
  plan({ id: 'a', date: '2027-03-11', startTime: '09:00', endTime: '12:30', tag: 'Express', estimate: 92.75, note: 'north side' }),
  plan({ id: 'b', date: '2027-03-12', startTime: '22:00', endTime: '01:30', platform: 'doordash' }),
  plan({ id: 'c', date: '2027-03-15', startTime: '09:00', endTime: '11:00', platform: 'income', source: 'Studio' }),
  plan({ id: 'd', date: '2027-03-16', platform: 'income', source: 'Invoice', estimate: 300 }),
  plan({ id: 'e', date: '2027-03-17', startTime: '09:00', endTime: '11:00', skipped: true }),
];
extra = [doc({ id: 's', date: '2027-03-09', startTime: '09:00', endTime: '11:00' }, 'shifts')];
g.run('setup');
ok(JSON.stringify(view(g)) === JSON.stringify([
  'Amazon Flex, Express 2027-03-11T17:00:00.000Z 2027-03-11T20:30:00.000Z',
  'DoorDash 2027-03-13T06:00:00.000Z 2027-03-13T09:30:00.000Z',
  'Studio 2027-03-15T16:00:00.000Z 2027-03-15T18:00:00.000Z',
]), 'planned blocks with times are added: overnight ends the next day, local time holds across the clock change');
ok(g.summit().events.find((e) => e.title.startsWith('Amazon')).description === 'Expected pay $92.75\nnorth side\nPlanned in Summit. Change it there.', 'expected pay and note are in the details, not the title');
ok(g.world.triggers.length === 1 && g.world.triggers[0].minutes === 10, 'it then runs every 10 minutes');
g.run('setup');
ok(g.world.triggers.length === 1 && view(g).length === 3, 'running setup again doesn’t double anything');
let w = g.world.writes; g.run('sync');
ok(g.world.writes === w, 'nothing changed → nothing written');

plans = plans.filter((p) => p.id !== 'c').map((p) => (p.id === 'a' ? { ...p, startTime: '10:00', endTime: '13:30', tag: '' } : p));
g.run('sync');
ok(JSON.stringify(view(g)) === JSON.stringify(['Amazon Flex 2027-03-11T18:00:00.000Z 2027-03-11T21:30:00.000Z', 'DoorDash 2027-03-13T06:00:00.000Z 2027-03-13T09:30:00.000Z']), 'moving, editing and deleting a block in Summit reaches the calendar');

const mine = g.summit().createEvent('My own note', new Date('2027-03-12T18:00:00Z'), new Date('2027-03-12T19:00:00Z'));
g.summit().events[0].setTime(new Date('2027-03-11T23:00:00Z'), new Date('2027-03-12T01:00:00Z'));
g.run('sync');
ok(view(g)[0] === 'Amazon Flex 2027-03-11T18:00:00.000Z 2027-03-11T21:30:00.000Z', 'an event moved in Google Calendar goes back to Summit’s time');
ok(g.summit().events.includes(mine) && g.main.events.length === 1, 'events it didn’t make, and other calendars, are left alone');

plans = plans.map((p) => (p.id === 'a' ? { ...p, loggedType: 'shift', loggedId: 'x' } : p));
g.run('sync');
ok(view(g).some((x) => x.startsWith('Amazon Flex')), 'a block you’ve logged stays on the calendar');

// A block that began just before the 14-day window, running into it.
g.summit().createEvent('DoorDash', new Date('2027-02-24T06:00:00Z'), new Date('2027-02-24T09:30:00Z')).setTag('summitPlan', 'old');
g.run('sync');
ok(g.summit().events.some((e) => e.getTag('summitPlan') === 'old'), 'older blocks stay put');

w = g.world.writes;
const fails2 = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
fsStatus = 503;
const m1 = fails2(() => g.run('sync'));
fsStatus = 200; authStatus = 400;
const m2 = fails2(() => g.run('sync'));
authStatus = 200;
ok(/Couldn’t read your plans/.test(m1) && /Copy the script again/.test(m2) && g.world.writes === w, 'if Summit can’t be read, it says so and the calendar is untouched');
ok(/No key yet/.test(fails2(() => appsScript(source, { fetch, now: NOW }).run('setup'))), 'without a key it says where to get one');
ok(['a@b.co', 'ab@b.co', 'abc@b.co', 'abcd@b.co'].every((e) => fails2(() => start(keyFor(e)).run('sync')) === ''), 'keys of every length decode');

plans = Array.from({ length: 100 }, (_, i) => plan({ id: `m${i}`, date: `2027-04-${String((i % 28) + 1).padStart(2, '0')}`, startTime: '09:00', endTime: '10:00' }));
const big = start(); big.run('sync'); const n1 = big.summit().events.length; big.run('sync');
ok(n1 === 80 && big.summit().events.length === 100, 'a big first export is spread over two runs');
g.world.calendars.delete(g.world.props.get('calendarId'));
g.run('sync');
ok(g.summit().events.length === 80, 'if you delete the Summit calendar, it makes a new one');
g.run('stop');
ok(g.world.triggers.length === 0, 'stop ends the updates');

console.log('\n' + (fails.length ? `FAILED (${fails.length}):\n- ` + fails.join('\n- ') : 'CALENDAR: ALL PASSED ✓'));
process.exit(fails.length ? 1 : 0);
