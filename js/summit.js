// summit.js — the climb on Home, savings goals and milestones.
// Everything here reads and writes through store.js, so it syncs like the rest.
import * as store from './store.js';

const $ = (sel, root = document) => root.querySelector(sel);
let C = null; // helpers from app.js
const esc = (s) => C.escapeHtml(String(s ?? ''));

const parse = (iso) => new Date(iso + 'T00:00:00');
const fmtDay = (iso) => parse(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const fmtDayYear = (iso) => parse(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fmtMonth = (iso) => parse(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const daysTo = (iso, from = store.todayISO()) => Math.round((parse(iso) - parse(from)) / 86400000);

// "Today", "Tomorrow", "in 12 days", "3 days late"
function away(iso) {
  const n = daysTo(iso);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n < 0) return n === -1 ? '1 day late' : `${-n} days late`;
  return n < 60 ? `in ${n} days` : `in ${Math.round(n / 30.44)} months`;
}

// ---------------------------------------------------------------------------
// The climb: this month's income drawn as a route to the flag.
// Left to right is the month, bottom to top is money. The mountain's near flank
// is an even pace from $0 on the first day to the goal on the last, so a route
// drawn in the sky is ahead of it and one cut into the rock is behind.
// ---------------------------------------------------------------------------
let drawn = false; // the route draws itself once per visit
export function renderClimb(host, g) {
  const W = Math.max(280, Math.round(host.clientWidth || 340));
  const H = W < 520 ? 176 : 232;
  const top = 34, base = H - 24, left = 6;
  const peakX = Math.round(W * (W < 520 ? 0.8 : 0.84));
  const n = g.days.length;
  const goal = g.goal || g.baseGoal;
  const last = g.days[n - 1].projected ?? g.earned;
  // Past the goal the route keeps climbing, up to the top of the frame.
  const scaleMax = Math.max(goal, Math.min(goal * 1.25, Math.max(g.earned, last)));
  const y = (v) => base - (Math.min(v, scaleMax) / scaleMax) * (base - top);
  const x = (i) => left + (i / n) * (peakX - left); // i days completed
  const py = y(goal);
  const pt = (px, pv) => `${px.toFixed(1)},${pv.toFixed(1)}`;

  const todayI = g.days.findIndex((d) => d.projected != null); // today's index
  const earned = [pt(x(0), base)];
  g.days.forEach((d, i) => { if (d.earned != null) earned.push(pt(x(i + 1), y(d.earned))); });
  const nowX = x(todayI + 1), nowY = y(g.earned);
  const planned = [];
  if (g.planned > 0) {
    // Today's still-open plans start from where the route is now.
    planned.push(pt(nowX, nowY));
    g.days.forEach((d, i) => { if (d.projected != null) planned.push(pt(x(i + 1), y(d.projected))); });
  }

  // The far flank, and two seams of rock on the near one.
  const far = `${pt(peakX, py)} ${pt(peakX + (W - peakX) * 0.34, py + (base - py) * 0.3)} ${pt(peakX + (W - peakX) * 0.56, py + (base - py) * 0.38)} ${pt(W, py + (base - py) * 0.86)} ${pt(W, base)}`;
  const seam = (a, b, c) => `M${pt(peakX - (peakX - left) * a, py + (base - py) * a)} L${pt(peakX - (peakX - left) * b, py + (base - py) * c)} L${pt(peakX - (peakX - left) * (b - 0.1), base)}`;

  const label = `${C.fmtMoney0(g.earned)} earned of ${C.fmtMoney0(goal)}, day ${g.daysElapsed} of ${g.totalDays}`
    + (g.planned > 0 ? `, ${C.fmtMoney0(g.projected)} with planned work` : '');
  const anim = !drawn && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}" class="${anim ? 'draw' : ''}">
    <polygon class="c-far" points="${pt(peakX - (peakX - left) * 0.22, base)} ${far}"/>
    <polygon class="c-near" points="${pt(left, base)} ${pt(peakX, py)} ${pt(peakX + (W - peakX) * 0.12, py + (base - py) * 0.5)} ${pt(peakX - (W - peakX) * 0.1, base)}"/>
    <path class="c-seam" d="${seam(0.12, 0.2, 0.52)} ${seam(0.42, 0.42, 0.72)}"/>
    <line class="c-pace" x1="${left}" y1="${base}" x2="${peakX}" y2="${py}"/>
    <line class="c-ground" x1="0" y1="${base}" x2="${W}" y2="${base}"/>
    <path class="c-pole" d="M${peakX} ${py}V${py - 24}"/>
    <path class="c-flag" d="M${peakX} ${py - 24}h17l-4.5 5.5 4.5 5.5h-17z"/>
    ${planned.length ? `<polyline class="c-plan" points="${planned.join(' ')}"/>` : ''}
    <polyline class="c-out" pathLength="1" points="${earned.join(' ')}"/>
    <polyline class="c-route" pathLength="1" points="${earned.join(' ')}"/>
    <circle class="c-now" cx="${nowX}" cy="${nowY}" r="5"/>
    <text class="c-axis" x="${left}" y="${H - 7}">${fmtDay(g.start)}</text>
    <text class="c-axis end" x="${peakX}" y="${H - 7}">${fmtDay(g.end)}</text>
    <text class="c-goal end" x="${peakX - 8}" y="${py - 12}">${C.fmtMoney0(goal)}</text>
  </svg>`;
  drawn = true;
}

// ---------------------------------------------------------------------------
// Milestones
// ---------------------------------------------------------------------------
let editMs = null;

function msRow(m, { editable = true, when = true } = {}) {
  const late = !m.done && m.date && m.date < store.todayISO();
  const side = m.done ? (m.doneOn ? `Done ${fmtDay(m.doneOn)}` : 'Done') : m.date ? away(m.date) : '';
  const sub = [m.date ? fmtDay(m.date) : 'No date', esc(m.group)].filter(Boolean).join(', ');
  const body = `<span class="ms-title">${esc(m.title)}</span><span class="ms-sub">${sub}</span>`;
  return `<li class="ms${m.done ? ' done' : ''}${late ? ' late' : ''}" data-ms="${esc(m.id)}">
    <label class="tick"><input type="checkbox" data-ms-done="${esc(m.id)}"${m.done ? ' checked' : ''} aria-label="${esc(m.title)}, done" /><i></i></label>
    ${editable ? `<button type="button" class="ms-main" data-ms-edit="${esc(m.id)}">${body}</button>` : `<span class="ms-main">${body}</span>`}
    ${when ? `<span class="ms-when">${side}</span>` : ''}
  </li>`;
}

export function renderHomeMilestones() {
  const host = $('#home-milestones');
  const all = store.getMilestones();
  const open = all.filter((m) => !m.done);
  if (!all.length) {
    host.innerHTML = `<div class="card-head"><h2>Next up</h2></div>
      <p class="muted">Add the dates you're working toward and the next three will sit here.</p>
      <button type="button" class="btn small" data-goto="milestones">Add milestones</button>`;
    return;
  }
  host.innerHTML = `<div class="card-head"><h2>Next up</h2><button type="button" class="btn small" data-goto="milestones">All milestones</button></div>
    ${open.length ? `<ul class="ms-list">${open.slice(0, 3).map((m) => msRow(m, { editable: false })).join('')}</ul>` : '<p class="muted">Every milestone is done.</p>'}`;
}

export function renderMilestones() {
  const host = $('#ms-list');
  const all = store.getMilestones();
  $('#ms-groups').innerHTML = [...new Set(all.map((m) => m.group).filter(Boolean))].map((g) => `<option value="${esc(g)}"></option>`).join('');
  if (!all.length) { host.innerHTML = '<p class="empty">No milestones yet. Add one, or paste a whole list below.</p>'; return; }
  const open = all.filter((m) => !m.done), done = all.filter((m) => m.done).sort((a, b) => (b.doneOn || b.date).localeCompare(a.doneOn || a.date));
  // Keep "Done" open if it was: ticking something off re-renders this list.
  const wasOpen = $('#ms-done')?.open;
  let html = '', month = null;
  for (const m of open) {
    const k = m.date ? fmtMonth(m.date) : 'No date';
    if (k !== month) { html += `${month !== null ? '</ul>' : ''}<h3 class="ms-month">${k}</h3><ul class="ms-list">`; month = k; }
    html += msRow(m);
  }
  if (month !== null) html += '</ul>';
  if (!open.length) html = '<p class="empty">Every milestone is done.</p>';
  if (done.length) html += `<details class="fold" id="ms-done"${wasOpen ? ' open' : ''}><summary>Done (${done.length})</summary><ul class="ms-list">${done.map((m) => msRow(m)).join('')}</ul></details>`;
  host.innerHTML = html;
}

function openMsForm(m = null) {
  const f = $('#ms-form');
  f.reset();
  editMs = m ? m.id : null;
  if (m) { f.elements.title.value = m.title; f.elements.date.value = m.date; f.elements.group.value = m.group; }
  $('#ms-submit').textContent = m ? 'Save changes' : 'Add milestone';
  $('#ms-delete').classList.toggle('hidden', !m);
  f.classList.remove('hidden');
  f.scrollIntoView({ block: 'nearest' });
  f.elements.title.focus({ preventScroll: true });
}
function closeMsForm() { editMs = null; $('#ms-form').classList.add('hidden'); }

// ---------------------------------------------------------------------------
// Savings goals
// ---------------------------------------------------------------------------
let editSave = null;
let openSave = null; // the goal whose "set money aside" form is showing

const saveBar = (g) => `<span class="bar" role="img" aria-label="${Math.round(g.pct)}% saved"><i style="width:${g.pct}%"></i></span>`;
function saveHint(g) {
  if (g.target > 0 && g.saved >= g.target) return 'Fully saved';
  const by = g.by ? ` by ${fmtDayYear(g.by)}` : '';
  if (g.by && g.by < store.todayISO()) return `${C.fmtMoney0(g.left)} to go, target date passed`;
  return `${C.fmtMoney0(g.left)} to go${by}${g.perMonth ? `, about ${C.fmtMoney0(g.perMonth)} a month` : ''}`;
}

export function renderHomeSavings() {
  const host = $('#home-savings');
  const goals = store.getSavings();
  if (!goals.length) {
    host.innerHTML = `<div class="card-head"><h2>Saving for</h2></div>
      <p class="muted">Name what the money is for, then set some aside each time you're paid.</p>
      <button type="button" class="btn small" data-goto="savings">Add a savings goal</button>`;
    return;
  }
  host.innerHTML = `<div class="card-head"><h2>Saving for</h2><button type="button" class="btn small" data-goto="savings">Set money aside</button></div>
    <ul class="save-list">${goals.map((g) => `<li class="save"><div class="save-top"><b>${esc(g.name)}</b><span class="save-amt"><b>${C.fmtMoney0(g.saved)}</b> of ${C.fmtMoney0(g.target)}</span></div>${saveBar(g)}<p class="save-hint">${saveHint(g)}</p></li>`).join('')}</ul>`;
}

export function renderSavings() {
  const host = $('#savings-list');
  const goals = store.getSavings();
  if (!goals.length) { host.innerHTML = '<li class="empty">No savings goals yet. Add one to start putting money toward it.</li>'; return; }
  // A half-typed amount survives a re-render (cloud sync can cause one any time).
  const typed = $('.dep-form [name=amount]', host)?.value || '';
  host.innerHTML = goals.map((g) => {
    const deps = store.getDeposits(g.id);
    const open = openSave === g.id;
    return `<li class="save" data-save="${esc(g.id)}">
      <div class="save-top"><b>${esc(g.name)}</b><span class="save-amt"><b>${C.fmtMoney0(g.saved)}</b> of ${C.fmtMoney0(g.target)}</span></div>
      ${saveBar(g)}
      <p class="save-hint">${saveHint(g)}</p>
      <div class="save-acts"><button type="button" class="btn small" data-save-open aria-expanded="${open}">${open ? 'Close' : 'Set money aside'}</button><button type="button" class="btn small" data-save-edit>Edit goal</button></div>
      ${open ? `<form class="dep-form form">
        <div class="field"><label for="dep-amount">Amount ($)</label><input type="number" id="dep-amount" name="amount" step="0.01" min="0" inputmode="decimal" placeholder="100" value="${esc(typed)}" /></div>
        <div class="btn-row"><button type="submit" class="btn primary" data-dep="in">Set aside</button><button type="submit" class="btn" data-dep="out">Take out</button></div>
        ${deps.length ? `<ul class="dep-list">${deps.slice(0, 12).map((d) => `<li><span>${fmtDayYear(d.date)}</span><b>${d.amount < 0 ? 'Took out ' : ''}${C.fmtMoney(Math.abs(d.amount))}</b><button type="button" class="rec-del" data-dep-del="${esc(d.id)}" aria-label="Delete this entry">×</button></li>`).join('')}</ul>` : ''}
      </form>` : ''}
    </li>`;
  }).join('');
}

function openSaveForm(g = null) {
  const f = $('#saving-form');
  f.reset();
  editSave = g ? g.id : null;
  if (g) { f.elements.name.value = g.name; f.elements.target.value = g.target; f.elements.by.value = g.by; }
  $('#saving-submit').textContent = g ? 'Save changes' : 'Add goal';
  $('#saving-delete').classList.toggle('hidden', !g);
  f.classList.remove('hidden');
  f.scrollIntoView({ block: 'nearest' });
  f.elements.name.focus({ preventScroll: true });
}
function closeSaveForm() { editSave = null; $('#saving-form').classList.add('hidden'); }

// ---------------------------------------------------------------------------
export function initSummit(ctx) {
  C = ctx;

  // Ticking a milestone works the same on Home and Goals.
  document.addEventListener('change', (e) => {
    const t = e.target.closest('[data-ms-done]');
    if (!t) return;
    const m = store.setMilestoneDone(t.dataset.msDone, t.checked);
    if (m) C.toast(m.done ? 'Milestone done' : 'Milestone reopened');
  });
  document.addEventListener('click', (e) => {
    const go = e.target.closest('[data-goto]');
    if (go) {
      C.showView('goals');
      const which = go.dataset.goto;
      if (which === 'milestones' && !store.getMilestones().length) openMsForm();
      if (which === 'savings') {
        const goals = store.getSavings();
        if (!goals.length) openSaveForm();
        else { if (goals.length === 1) openSave = goals[0].id; renderSavings(); }
      }
      $(`#${which}-card`).scrollIntoView({ block: 'start' });
    }
  });

  $('#ms-new').addEventListener('click', () => openMsForm());
  $('#ms-cancel').addEventListener('click', closeMsForm);
  $('#ms-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ms-edit]');
    const m = b && store.getMilestones().find((x) => x.id === b.dataset.msEdit);
    if (m) openMsForm(m);
  });
  $('#ms-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const data = { title: f.title.value.trim(), date: f.date.value, group: f.group.value.trim() };
    if (!data.title || !data.date) { C.toast('Enter a milestone and a date'); return; }
    if (editMs) store.updateMilestone(editMs, data); else store.addMilestone(data);
    C.toast(editMs ? 'Milestone updated' : 'Milestone added');
    closeMsForm();
  });
  $('#ms-delete').addEventListener('click', () => {
    if (!editMs || !confirm('Delete this milestone?')) return;
    store.deleteMilestone(editMs); closeMsForm(); C.toast('Milestone deleted');
  });
  $('#ms-paste-add').addEventListener('click', () => {
    const box = $('#ms-paste'), note = $('#ms-paste-note');
    if (!box.value.trim()) { box.focus(); return; }
    const r = store.addSummitLines(box.value);
    const n = (k, one, many) => (k ? `${k} ${k === 1 ? one : many}` : '');
    const did = [n(r.milestones, 'milestone added', 'milestones added'), n(r.savings, 'savings goal added', 'savings goals added'), n(r.updated, 'updated', 'updated')].filter(Boolean).join(', ');
    note.textContent = `${did ? did + '.' : 'Nothing added.'}${r.bad.length ? ` ${n(r.bad.length, "line wasn't", "lines weren't")} in the right format and ${r.bad.length === 1 ? 'is' : 'are'} still in the box.` : ''}`;
    note.classList.remove('hidden');
    box.value = r.bad.join('\n');
  });

  $('#saving-new').addEventListener('click', () => openSaveForm());
  $('#saving-cancel').addEventListener('click', closeSaveForm);
  $('#saving-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const data = { name: f.name.value.trim(), target: f.target.value, by: f.by.value };
    if (!data.name || !(+data.target > 0)) { C.toast('Enter a name and a target'); return; }
    if (editSave) store.updateSaving(editSave, data); else store.addSaving(data);
    C.toast(editSave ? 'Goal updated' : 'Goal added');
    closeSaveForm();
  });
  $('#saving-delete').addEventListener('click', () => {
    if (!editSave || !confirm('Delete this savings goal and everything recorded in it?')) return;
    store.deleteSaving(editSave); closeSaveForm(); C.toast('Goal deleted');
  });
  $('#savings-list').addEventListener('click', (e) => {
    const li = e.target.closest('[data-save]');
    if (!li) return;
    const id = li.dataset.save;
    if (e.target.closest('[data-save-open]')) {
      openSave = openSave === id ? null : id;
      const box = $('.dep-form [name=amount]', $('#savings-list')); if (box) box.value = '';
      renderSavings();
      $('.dep-form [name=amount]', $('#savings-list'))?.focus();
    } else if (e.target.closest('[data-save-edit]')) openSaveForm(store.getSavings().find((g) => g.id === id));
    const del = e.target.closest('[data-dep-del]');
    if (del && confirm('Delete this entry?')) store.deleteDeposit(del.dataset.depDel);
  });
  $('#savings-list').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const id = f.closest('[data-save]').dataset.save;
    const v = Math.abs(parseFloat(f.elements.amount.value)) || 0;
    if (!v) { C.toast('Enter an amount'); return; }
    const out = e.submitter?.dataset.dep === 'out';
    f.elements.amount.value = '';
    store.addDeposit({ goalId: id, amount: out ? -v : v, date: store.todayISO() });
    C.toast(out ? `Took out ${C.fmtMoney0(v)}` : `Set aside ${C.fmtMoney0(v)}`);
  });
}
