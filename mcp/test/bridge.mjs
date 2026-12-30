// Tests for bridge.mjs: every combination, then a full run through the command
// line against a fake Firebase that keeps what is written.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reconcile } from '../bridge.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let fails = 0;
const ok = (c, m) => { console.log(`  ${c ? '✓' : '✗'} ${m}`); if (!c) fails++; };
console.log('\nMilestone bridge');

const one = (done, linkDone, theirs) => reconcile([{ id: 'm', link: 'x', done, linkDone }], theirs === undefined ? {} : { x: theirs });
const empty = (r) => !r.app.length && !r.settle.length && !Object.keys(r.dashboard).length;
ok(empty(one(false, false, false)) && empty(one(true, true, true)), 'already agreed: nothing to do');
ok(one(false, false, true).app[0].done === true, 'checked on the dashboard: checked in the app');
ok(one(true, true, false).app[0].done === false, 'unchecked on the dashboard: unchecked in the app');
ok(one(true, false, false).dashboard.x === true && !one(true, false, false).settle.length, 'checked in the app: sent to the dashboard, not settled yet');
ok(one(false, true, true).dashboard.x === false, 'unchecked in the app: sent to the dashboard');
ok(one(true, false, true).settle[0] === 'm', 'checked on both sides: just settled');
ok(one(true, false).dashboard.x === true && empty(one(false, false)), 'not on the dashboard yet counts as unchanged');
ok(empty(reconcile([{ id: 'm', link: '', done: true, linkDone: false }], {})), 'milestones without a link stay out of it');

const docs = new Map(); // "<collection>/<key>" → fields
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.includes('/v1/token')) return send({ id_token: 't', refresh_token: 'r', expires_in: '3600', user_id: 'u' });
    const j = JSON.parse(body);
    if (req.url.endsWith(':commit')) {
      for (const w of j.writes) {
        const [coll, key] = w.update.name.split('/').slice(-2);
        docs.set(`${coll}/${key}`, { ...w.update.fields, ts: { timestampValue: new Date().toISOString() } });
      }
      return send({});
    }
    const coll = j.structuredQuery.from[0].collectionId;
    send([...docs].filter(([k]) => k.startsWith(coll + '/')).map(([k, fields]) => ({ document: { name: `x/${k}`, fields } })));
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${fake.address().port}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-'));
const file = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };
const key = 'gt1.' + Buffer.from(JSON.stringify({ k: 'k', p: 'p', r: 'r', e: '' })).toString('base64url');
const cli = (...args) => new Promise((resolve) => execFile('node', [path.join(here, '../bridge.mjs'), ...args], {
  env: { PATH: process.env.PATH, HOME: dir, GIG_CACHE_DIR: dir, GIG_TRACKER_KEY: key, GIG_TEST_AUTH_URL: url, GIG_TEST_FIRESTORE_URL: url },
}, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout ? JSON.parse(stdout) : null, stderr })));
const appDone = (link) => [...docs.values()].map((f) => f.data.mapValue?.fields).find((f) => f?.link?.stringValue === link);

let r = await cli('add', file('list.txt', '2027-01-06 | Forms | Send the forms | a\n2027-02-01 | Work | Launch | b\n2027-03-01 | Work | No link here\nsave | Big fund | 5000 | 2027-08-01\nnonsense'));
ok(r.code === 0 && r.out.milestones === 3 && r.out.savings === 1 && r.out.bad === 1 && [...docs.keys()].every((k) => k.startsWith('summit/')), 'add: milestones and a savings goal, all in their own collection');
r = await cli('list');
ok(r.out.linked.length === 2 && !/Send the forms/.test(JSON.stringify(r.out)), 'list: linked ids only, no titles');
r = await cli('sync', file('s.json', '{"a":true,"b":false}'));
ok(r.out.changed_in_app === 1 && appDone('a').done.booleanValue === true && appDone('a').linkDone.booleanValue === true && /^\d{4}-/.test(appDone('a').doneOn.stringValue), 'sync: a dashboard check-off lands in the app with its date');
const n = docs.size;
r = await cli('sync', file('s.json', '{"a":true,"b":false}'));
ok(r.out.changed_in_app === 0 && r.out.settled === 0 && !Object.keys(r.out.write_to_dashboard).length && docs.size === n, 'sync again: nothing left to do');
const b = appDone('b'); b.done = { booleanValue: true }; // checked off on the phone
r = await cli('sync', file('s.json', '{"a":true,"b":false}'));
ok(r.out.write_to_dashboard.b === true && appDone('b').linkDone.booleanValue === false, 'sync: an app check-off is handed over for the dashboard');
r = await cli('sync', file('s.json', '{"a":true,"b":false}'));
ok(r.out.write_to_dashboard.b === true, 'if the dashboard write failed, the next run tries again');
r = await cli('sync', file('s.json', '{"a":true,"b":true}'));
ok(r.out.settled === 1 && appDone('b').linkDone.booleanValue === true, 'once the dashboard shows it, both sides are settled');
r = await cli('sync', file('s.json', '[]'));
ok(r.code === 1 && /must be an object/.test(r.stderr), 'a malformed file is refused');

fake.close(); fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `\nBRIDGE: ${fails} FAILED` : '\nBRIDGE: ALL PASSED ✓');
process.exit(fails ? 1 : 0);
