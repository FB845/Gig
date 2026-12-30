#!/usr/bin/env node
// bridge.mjs — keeps milestone check-offs in step with another dashboard.
//
// The app and the dashboard can't reach each other, so something in between
// (a scheduled job, twice a day) reads the dashboard's checklist, runs this,
// and writes back what this prints. Only milestones that have a `link` (the id
// of the matching item on the dashboard) take part, and only "done" moves.
//
//   node mcp/bridge.mjs list                 the linked ids, and where each stands
//   node mcp/bridge.mjs sync states.json     states.json = { "<link>": true|false }
//        → copies the dashboard's changes into the app, and prints
//          { "write_to_dashboard": { "<link>": true|false }, … }.
//          Write those, then run `sync` again with the new states to settle up.
//   node mcp/bridge.mjs add list.txt         adds or updates milestones and savings
//        goals, in the same format as "Add several" in the app
//
// Each milestone remembers `linkDone`, the state both sides last agreed on.
// Whichever side differs from it is the one that changed, so it wins. With only
// two states, two sides that both changed are already equal. A link missing
// from states.json counts as unchanged.
//
// Needs the connection key (GIG_TRACKER_KEY, or ~/.config/gig-tracker/key). Set
// TZ to your time zone so "done on" gets your date. Nothing to install.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function reconcile(milestones, states) {
  const out = { app: [], dashboard: {}, settle: [] };
  for (const m of milestones) {
    if (!m.link) continue;
    const theirs = typeof states[m.link] === 'boolean' ? states[m.link] : !!m.linkDone;
    const base = !!m.linkDone;
    if (theirs === m.done) { if (base !== m.done) out.settle.push(m.id); }
    else if (theirs !== base) out.app.push({ id: m.id, done: theirs });
    else out.dashboard[m.link] = m.done; // settled only once the dashboard shows it
  }
  return out;
}

export async function run(argv, { cloud }) {
  const [cmd, file] = argv;
  await cloud.pull();
  const linked = () => cloud.store.getMilestones().filter((m) => m.link);
  if (cmd === 'list') return { linked: linked().map((m) => ({ link: m.link, done: m.done, last_agreed: m.linkDone })) };
  if (cmd === 'add') {
    const r = await cloud.mutate((s) => s.addSummitLines(fs.readFileSync(file, 'utf8')));
    return { ...r.result, bad: r.result.bad.length, written: r.written };
  }
  if (cmd === 'sync') {
    const states = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!states || typeof states !== 'object' || Array.isArray(states)) throw new Error('states.json must be an object: { "<link>": true or false }');
    const plan = reconcile(linked(), states);
    if (plan.app.length || plan.settle.length) {
      await cloud.mutate((s) => {
        for (const c of plan.app) { s.setMilestoneDone(c.id, c.done); s.updateMilestone(c.id, { linkDone: c.done }); }
        for (const m of s.getMilestones()) if (plan.settle.includes(m.id)) s.updateMilestone(m.id, { linkDone: m.done });
      });
    }
    return { linked: linked().length, changed_in_app: plan.app.length, settled: plan.settle.length, write_to_dashboard: plan.dashboard };
  }
  throw new Error('Use: list | sync <states.json> | add <list.txt>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const log = console.log; console.log = () => {}; // sync-core talks; stdout is for JSON
    await import('./scripts/sync-core.mjs');
    console.log = log;
    const { NO_KEY, endpoints, loadKey, storage } = await import('./config.mjs');
    const { createCloud } = await import('./lib/cloud.js');
    const key = loadKey();
    if (!key) throw new Error(NO_KEY);
    console.log(JSON.stringify(await run(process.argv.slice(2), { cloud: createCloud({ key, storage, endpoints, deviceId: 'bridge' }) }), null, 2));
  } catch (e) {
    console.error(String((e && e.message) || e));
    process.exit(1);
  }
}
