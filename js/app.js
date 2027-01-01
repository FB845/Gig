// app.js — UI wiring for Summit: income, goals, savings and milestones.
import * as store from './store.js';
import * as charts from './charts.js';
import * as sync from './sync.js';
import * as summit from './summit.js';
import { initDesk, renderDesk } from './desk.js';
import { initTime24 } from './time24.js';
import * as claude from './claude.js';
import weeklySummary from './plugins/weekly-summary.js';

const { PLATFORMS, EXPENSE_CATEGORIES } = store;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  period: 'month',
  logMode: 'shift',
  editShiftId: null,
  editExpenseId: null,
  editIncomeId: null,
  editPlanId: null,
  fromPlanId: null, // the plan a shift/income is being logged from ("Log it")
  editGoal: null,   // 'week' | 'month' while its amount is being changed
};

// ---------- money / format helpers ----------
const fmtMoney = (n, dp = 2) => (n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
const fmtMoney0 = (n) => (Math.round(n) === 0 ? '$0' : fmtMoney(n, 0));
const fmt1 = (n) => (Math.round(n * 10) / 10).toLocaleString();
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const platOf = (p) => PLATFORMS[p] || PLATFORMS.other;
const INCOME_COLOR = 'var(--income)';

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 2400);
}

const parseISO = (iso) => new Date(iso + 'T00:00:00');
const fmtDate = (iso, opts) => parseISO(iso).toLocaleDateString(undefined, opts);
const friendlyDate = (iso) => fmtDate(iso, { weekday: 'short', month: 'short', day: 'numeric' });
const shortDate = (iso) => fmtDate(iso, { month: 'short', day: 'numeric' });
const dowShort = (iso) => fmtDate(iso, { weekday: 'short' });
const dowLong = (iso) => fmtDate(iso, { weekday: 'long' });

// =====================================================================
// Navigation
// =====================================================================
const SCREEN_TITLES = { dashboard: 'Home', goals: 'Goals', log: 'Log', trends: 'Trends', settings: 'Settings', desk: 'Plan desk' };

function renderView(name) {
  if (name === 'dashboard') renderDashboard();
  else if (name === 'goals') renderGoals();
  else if (name === 'log') renderLogList();
  else if (name === 'trends') { renderTrends(); mountClaude('trends'); }
  else if (name === 'desk') renderDesk();
}
const activeView = () => ($('.view.active')?.id || '').replace('view-', '');

function showView(name) {
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  $('#screen-title').textContent = SCREEN_TITLES[name] || 'Home';
  $$('.tab, .snav').forEach((t) => {
    const on = t.dataset.view === name;
    t.classList.toggle('active', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  window.scrollTo({ top: 0, behavior: 'instant' });
  renderView(name);
  checkDue();
}

$$('.tab, .snav').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

$$('#period-pills .seg').forEach((p) => p.addEventListener('click', () => {
  state.period = p.dataset.period;
  $$('#period-pills .seg').forEach((x) => x.classList.toggle('active', x === p));
  renderDashboard();
}));

$('#quick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-quick]');
  if (!b) return;
  if (b.dataset.quick === 'expense') { resetExpenseForm(); showLogForm('expense'); showView('log'); return; }
  if (b.dataset.quick === 'income') { openIncomeForm(); return; }
  resetShiftForm(); showShiftForm();
});

// =====================================================================
// Home
// =====================================================================
function renderDashboard() {
  renderHero();
  summit.renderHomeMilestones();
  summit.renderHomeSavings();

  const { from, to } = store.rangeFor(state.period);
  const shifts = store.inRange(store.getShifts(), from, to);
  const expenses = store.inRange(store.getExpenses(), from, to);
  const incomes = store.inRange(store.getIncomes(), from, to);
  const s = store.summarize(shifts, expenses, undefined, incomes);
  renderMoney(s);
  renderGig(s);
  renderEarningsChart(shifts, incomes);
  renderSources(shifts, incomes);
  renderExpenses(expenses);
  renderRecent();
}

// This month's climb, with the week underneath.
function renderHero() {
  const m = store.climb('month');
  const w = store.weeklyGoalStats();
  $('#hero-head').innerHTML = `
    <h2>${fmtDate(m.start, { month: 'long' })} income</h2>
    <p class="hero-amt"><b>${fmtMoney0(m.earned)}</b> <span>of ${fmtMoney0(m.goal)}</span></p>
    <p class="hero-msg">${goalLine(m, 'month')}</p>`;
  summit.renderClimb($('#climb'), m);
  $('#hero-week').innerHTML = `
    <div class="hw-top"><span>This week</span><span class="hw-amt"><b>${fmtMoney0(w.earned)}</b> of ${fmtMoney0(w.goal)}</span></div>
    ${goalBar(w)}
    <p class="hw-msg">${goalLine(w, 'week')}</p>`;
}

// One plain sentence on where a goal stands. Never a per-day figure: income is
// uneven, and a quiet day isn't a miss.
function goalLine(g, unit) {
  const end = unit === 'week' ? dowLong(g.end) : shortDate(g.end);
  if (g.met) {
    if (g.goal === 0) return `Already covered by what you earned last ${unit}.`;
    return g.daysOff > 0 ? `Goal met with ${plural(g.daysOff, 'day')} to spare.` : 'Goal met.';
  }
  const pace = g.goal * (g.daysElapsed / g.totalDays);
  const need = `${fmtMoney0(g.remaining)} more ${g.daysLeft === 0 ? `today, the last day of the ${unit}` : `by ${end}`}`;
  if (g.projMet) return `${need}. Planned work covers it.`;
  if (g.planned > 0) return `${need}. Planned work brings ${fmtMoney0(g.planned)} of it.`;
  return g.earned > pace ? `${need}. You're ${fmtMoney0(g.earned - pace)} ahead of an even pace.` : `${need}.`;
}
function goalBar(g) {
  const plan = g.goal > 0 && !g.met ? Math.min(100 - g.pct, (g.planned / g.goal) * 100) : 0;
  return `<span class="bar" role="img" aria-label="${Math.round(g.pct)}% earned${plan ? `, ${Math.round(plan)}% more planned` : ''}"><i style="width:${g.pct}%"></i>${plan > 0 ? `<i class="plan" style="width:${plan}%"></i>` : ''}</span>`;
}

const PERIOD_NAME = { week: 'this week', month: 'this month', year: 'this year', all: 'all time' };
const statHTML = (key, label, value, cls = '', note = '') => `<div class="stat ${cls}" data-k="${key}"><dt>${label}</dt><dd>${value}</dd>${note ? `<small>${note}</small>` : ''}</div>`;

function renderMoney(s) {
  const rate = Math.round(store.getSettings().taxRate * 100);
  const split = s.manualIncome > 0 && s.gigIncome > 0 ? `${fmtMoney0(s.gigIncome)} gig, ${fmtMoney0(s.manualIncome)} other` : '';
  $('#money-card').innerHTML = `
    <div class="card-head"><h2>Money ${PERIOD_NAME[state.period]}</h2></div>
    <dl class="stats money">
      ${statHTML('net', 'Net', fmtMoney0(s.net), `big${s.net < 0 ? ' neg' : ''}`)}
      ${statHTML('in', 'In', fmtMoney0(s.totalIncome), '', split)}
      ${statHTML('out', 'Out', fmtMoney0(s.expenseTotal))}
      ${statHTML('tax', `Set aside for tax (${rate}%)`, fmtMoney0(s.taxSetAside), '', `after a ${fmtMoney0(Math.max(s.expenseTotal, s.mileageDeduction))} deduction`)}
      ${statHTML('take', 'Left after tax', fmtMoney0(s.takeHomeAfterTax))}
    </dl>`;
}

// Gig work keeps its own rates: other income has no miles or deliveries.
function renderGig(s) {
  const card = $('#gig-card');
  card.classList.toggle('hidden', !s.shiftCount);
  if (!s.shiftCount) return;
  let block = '';
  if (s.schedPlanned > 0) {
    const pct = Math.round(s.actualVsScheduledPct);
    const how = pct > 100 ? 'They ran over on average.' : pct < 100 ? 'You finish early on average.' : 'Right on time.';
    block = `<div class="block-time" id="flex-eff-card">
      <div class="hw-top"><span>Flex block time used</span><b>${pct}%</b></div>
      <span class="bar${pct > 100 ? ' over' : ''}"><i style="width:${Math.min(100, pct)}%"></i></span>
      <p class="muted small">${fmt1(s.schedActual)} h worked of ${fmt1(s.schedPlanned)} h scheduled, ${plural(s.schedShiftCount, 'block')}. ${how}</p></div>`;
  }
  card.innerHTML = `
    <div class="card-head"><h2>Gig work</h2><span class="muted">${plural(s.shiftCount, 'shift')}</span></div>
    <dl class="stats">
      ${statHTML('perHour', 'Per hour', s.hours ? fmtMoney(s.perHour) : '–', '', `${fmt1(s.hours)} hours`)}
      ${statHTML('perMile', 'Per mile', s.miles ? fmtMoney(s.perMile) : '–', '', `${fmt1(s.miles)} miles`)}
      ${statHTML('perJob', 'Per delivery', s.jobs ? fmtMoney(s.perJob) : '–', '', `${s.jobs.toLocaleString()} deliveries`)}
    </dl>${block}`;
}

function bucketByPeriod(shifts, incomes = []) {
  const day = state.period === 'week' || state.period === 'month';
  const buckets = new Map(); // key -> {flex,doordash,other,manual}
  const bucket = (iso) => {
    const key = day ? iso : iso.slice(0, 7);
    if (!buckets.has(key)) buckets.set(key, { label: day ? shortDate(iso) : monthLabel(key), values: { flex: 0, doordash: 0, other: 0, manual: 0 } });
    return buckets.get(key);
  };
  for (const sh of shifts) bucket(sh.date).values[sh.platform in PLATFORMS ? sh.platform : 'other'] += store.shiftIncome(sh);
  for (const inc of incomes) bucket(inc.date).values.manual += store.num(inc.amount);
  return [...buckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((e) => e[1]);
}
function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'short' });
}

function renderEarningsChart(shifts, incomes = []) {
  const data = bucketByPeriod(shifts, incomes);
  const all = [
    ...['flex', 'doordash', 'other'].map((k) => ({ key: k, label: PLATFORMS[k].short, color: PLATFORMS[k].color })),
    { key: 'manual', label: 'Other income', color: INCOME_COLOR },
  ];
  // Only sources with money in this range, so the legend stays short.
  const series = all.filter((s) => data.some((d) => d.values[s.key] > 0));
  charts.barChart($('#chart-earnings'), data, series, { empty: 'Nothing earned in this range yet.' });
  charts.legend($('#earn-legend'), series);
}

// One bar per category, longest first. rows: [{ name, value, color, note }]
function hbars(host, rows, empty, fmt = fmtMoney0) {
  if (!rows.length) { host.innerHTML = `<li class="empty">${empty}</li>`; return; }
  const max = Math.max(...rows.map((r) => r.value)) || 1;
  host.innerHTML = rows.map((r) => `<li class="hbar"><span class="hb-name">${escapeHtml(r.name)}</span><b class="hb-amt">${r.value ? fmt(r.value) : '–'}</b>
    <span class="hb-track"><i style="width:${Math.max(1, (r.value / max) * 100)}%;background:${r.color}"></i></span>${r.note ? `<small class="hb-note">${r.note}</small>` : ''}</li>`).join('');
}

// Gig platforms and every other source, side by side.
function renderSources(shifts, incomes = []) {
  const m = new Map();
  const add = (name, color, v) => { const o = m.get(name) || { name, color, value: 0 }; o.value += v; m.set(name, o); };
  shifts.forEach((s) => add(platOf(s.platform).label, platOf(s.platform).color, store.shiftIncome(s)));
  incomes.forEach((i) => add(i.source || 'Income', INCOME_COLOR, store.num(i.amount)));
  const rows = [...m.values()].filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  hbars($('#chart-source'), rows, 'Nothing earned in this range yet.');
}

function renderExpenses(expenses) {
  const byCat = new Map();
  expenses.forEach((e) => byCat.set(e.category, (byCat.get(e.category) || 0) + e.amount));
  const rows = [...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ name, value, color: 'var(--spend)' }));
  const total = rows.reduce((a, r) => a + r.value, 0);
  $('#expenses-total').textContent = total ? fmtMoney0(total) : '';
  hbars($('#chart-expenses'), rows, 'No expenses in this range.');
}

// Shifts and other income together, newest first.
function allIncome(from = '') {
  return [
    ...store.getShifts().map((item) => ({ item, type: 'shift' })),
    ...store.getIncomes().map((item) => ({ item, type: 'income' })),
  ].filter((r) => r.item.date >= from)
    .sort((a, b) => b.item.date.localeCompare(a.item.date) || (b.item.createdAt || '').localeCompare(a.item.createdAt || ''));
}

function renderRecent() {
  const rows = allIncome().slice(0, 6);
  $('#recent-list').innerHTML = rows.length ? rows.map((r) => recordRow(r.item, r.type, { del: false })).join('')
    : '<li class="empty">Nothing logged yet. Log a shift or add income to start the climb.</li>';
}

// Flex block types.
const tagHTML = (tag) => (tag ? `<span class="tag">${escapeHtml(tag)}</span>` : '');

// =====================================================================
// Log view (forms + lists)
// =====================================================================
function initForms() {
  $$('#log-segmented .seg').forEach((b) => b.addEventListener('click', () => showLogForm(b.dataset.log)));

  bindChips('#shift-platform');
  bindChips('#expense-platform');
  bindChips('#shift-tag');
  $('#shift-platform').addEventListener('click', (e) => { if (e.target.closest('.chip')) updateFlexUI(); });
  bindBlockPresets();
  updateFlexUI();

  $('#expense-category').innerHTML = EXPENSE_CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('');
  $('#shift-form [name=date]').value = store.todayISO();
  $('#expense-form [name=date]').value = store.todayISO();

  ['gross', 'tips', 'hoursH', 'hoursM', 'startTime', 'endTime', 'miles', 'jobs', 'mpg', 'amount', 'rate'].forEach((n) => {
    $(`#shift-form [name=${n}]`).addEventListener('input', updateShiftLive);
  });
  $$('#time-mode button').forEach((b) => b.addEventListener('click', () => setTimeMode(b.dataset.mode, true)));
  setTimeMode(loadTimeMode());
  $$('#pay-type button').forEach((b) => b.addEventListener('click', () => setPayType(b.dataset.pay, true)));
  setPayType(loadPayType());
  updateShiftLive();

  $('#shift-form').addEventListener('submit', onSaveShift);
  $('#expense-form').addEventListener('submit', onSaveExpense);
  $('#shift-reset').addEventListener('click', () => resetShiftForm());
  $('#expense-reset').addEventListener('click', () => resetExpenseForm());
  $('#goals-add-income').addEventListener('click', () => openIncomeForm());
  initPlanner();
}

// Switch the Log view to a segment: show its form (past drives have none) + list.
function showLogForm(mode) {
  state.logMode = mode;
  $$('#log-segmented .seg').forEach((x) => x.classList.toggle('active', x.dataset.log === mode));
  $('#shift-form').classList.toggle('hidden', mode !== 'shift');
  $('#plan-form').classList.toggle('hidden', mode !== 'plan');
  $('#expense-form').classList.toggle('hidden', mode !== 'expense');
  renderLogList();
}

function bindChips(sel) {
  const group = $(sel);
  if (!group) return;
  $$('.chip', group).forEach((c) => c.addEventListener('click', () => setChip(sel, c.dataset.val)));
}
function chipValue(sel) {
  const active = $(`${sel} .chip.active`);
  return active ? active.dataset.val : '';
}
function setChip(sel, val) {
  $$(`${sel} .chip`).forEach((c) => { const on = c.dataset.val === val; c.classList.toggle('active', on); c.setAttribute('aria-pressed', on); });
}

// Time worked is entered either as a duration (hours + minutes) or as start –
// finish clock times, and stored as decimal hours either way — so finishing at,
// say, 2h20m records 2.333 h (not rounded to :15/:30).
const TIME_MODE_KEY = 'gigtracker.timeMode';
function loadTimeMode() {
  try { return localStorage.getItem(TIME_MODE_KEY) === 'range' ? 'range' : 'duration'; } catch { return 'duration'; }
}
function timeMode() {
  return $('#time-mode button.active')?.dataset.mode === 'range' ? 'range' : 'duration';
}
// Switch the time input mode. `remember` saves it as this device's preference.
// Values carry across: range → duration copies the computed length over.
function setTimeMode(mode, remember = false) {
  const f = $('#shift-form');
  if (mode === 'duration' && timeMode() === 'range') {
    const h = store.hoursBetween(f.startTime.value, f.endTime.value);
    if (h) setFormHours(f, h);
  }
  $$('#time-mode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#time-duration').classList.toggle('hidden', mode !== 'duration');
  $('#time-range').classList.toggle('hidden', mode !== 'range');
  if (remember) { try { localStorage.setItem(TIME_MODE_KEY, mode); } catch { /* private mode */ } }
  updateShiftLive();
}
function getFormHours(f) {
  if (timeMode() === 'range') return store.hoursBetween(f.startTime.value, f.endTime.value);
  return (parseFloat(f.hoursH.value) || 0) + (parseFloat(f.hoursM.value) || 0) / 60;
}
function fmtHM(decimal) {
  const total = Math.round((Number(decimal) || 0) * 60);
  return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`;
}
// "HH:MM" plus decimal hours → "HH:MM" (wraps past midnight).
function addHoursToTime(t, hours) {
  const [h, m] = t.split(':').map(Number);
  const total = ((h * 60 + m + Math.round(hours * 60)) % 1440 + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
function setFormHours(f, decimal) {
  const d = Number(decimal) || 0;
  if (!d) { f.hoursH.value = ''; f.hoursM.value = ''; return; }
  let h = Math.floor(d + 1e-9);
  let m = Math.round((d - h) * 60);
  if (m === 60) { h += 1; m = 0; }
  f.hoursH.value = String(h);
  f.hoursM.value = String(m);
}

// Show/hide the Flex-only fields and adapt the hours label to the platform.
// Adapt the shared shift/income form to the selected platform: Flex-only
// block fields, gig-only pay/miles fields, income-only source + pay type, and
// the time input (hidden for flat income, which needs no hours).
function updateFlexUI() {
  const plat = chipValue('#shift-platform');
  const isIncome = plat === 'income';
  $$('#shift-form .flex-only').forEach((el) => el.classList.toggle('hidden', plat !== 'flex'));
  $$('#shift-form .gig-only').forEach((el) => el.classList.toggle('hidden', isIncome));
  $$('#shift-form .income-only').forEach((el) => el.classList.toggle('hidden', !isIncome));
  $('#time-field').classList.toggle('hidden', isIncome && payType() !== 'hourly');
  if (isIncome) {
    // Offer the sources you've used before.
    const used = [...new Set(store.getIncomes().map((i) => i.source))].slice(0, 12);
    $('#income-sources').innerHTML = used.map((s) => `<option value="${escapeHtml(s)}"></option>`).join('');
  }
  const editing = state.editShiftId || state.editIncomeId;
  $('#shift-form-title').textContent = state.fromPlanId
    ? `Log planned ${isIncome ? 'income' : 'block'}`
    : editing ? `Edit ${isIncome ? 'income' : 'shift'}` : isIncome ? 'Add income' : 'Log a shift';
  $('#shift-submit').textContent = `${editing ? 'Update' : 'Save'} ${isIncome ? 'income' : 'shift'}`;
  updateShiftLive();
}

const PAY_TYPE_KEY = 'gigtracker.payType';
function loadPayType() {
  try { return localStorage.getItem(PAY_TYPE_KEY) === 'hourly' ? 'hourly' : 'flat'; } catch { return 'flat'; }
}
function payType() {
  return $('#pay-type button.active')?.dataset.pay === 'hourly' ? 'hourly' : 'flat';
}
// Switch income between a flat amount and an hourly rate × time worked.
function setPayType(type, remember = false) {
  $$('#pay-type button').forEach((b) => b.classList.toggle('active', b.dataset.pay === type));
  const f = $('#shift-form');
  f.amount.classList.toggle('hidden', type !== 'flat');
  f.rate.classList.toggle('hidden', type !== 'hourly');
  $('#pay-label').textContent = type === 'hourly' ? 'Rate per hour ($)' : 'Amount ($)';
  if (remember) { try { localStorage.setItem(PAY_TYPE_KEY, type); } catch { /* private mode */ } }
  updateFlexUI();
}
// The income amount the form currently describes (flat, or rate × hours).
function incomeFormAmount(f) {
  if (payType() === 'hourly') return Math.round((parseFloat(f.rate.value) || 0) * getFormHours(f) * 100) / 100;
  return parseFloat(f.amount.value) || 0;
}

function bindBlockPresets() {
  const group = $('#shift-blockpreset');
  const custom = $('#shift-scheduled-custom');
  $$('.chip', group).forEach((c) => c.addEventListener('click', () => {
    $$('.chip', group).forEach((x) => x.classList.toggle('active', x === c));
    const isCustom = c.dataset.val === 'custom';
    custom.classList.toggle('hidden', !isCustom);
    if (isCustom) { custom.focus(); }
    else {
      const f = $('#shift-form');
      // Prefill actual = scheduled: the duration, or (start–finish mode) the
      // finish time from the start time.
      if (timeMode() === 'range') {
        if (f.startTime.value && !f.endTime.value) f.endTime.value = addHoursToTime(f.startTime.value, parseFloat(c.dataset.val));
      } else if (!f.hoursH.value && !f.hoursM.value) setFormHours(f, parseFloat(c.dataset.val));
    }
    updateShiftLive();
  }));
  custom.addEventListener('input', updateShiftLive);
}

// Currently selected scheduled block length (hours), 0 if none.
function getScheduledHours() {
  const active = $('#shift-blockpreset .chip.active');
  if (!active) return 0;
  if (active.dataset.val === 'custom') return parseFloat($('#shift-scheduled-custom').value) || 0;
  return parseFloat(active.dataset.val) || 0;
}

// Reflect a stored scheduledHours value back onto the preset chips (used on edit).
function setBlockPreset(scheduledHours) {
  const custom = $('#shift-scheduled-custom');
  $$('#shift-blockpreset .chip').forEach((c) => c.classList.remove('active'));
  custom.classList.add('hidden'); custom.value = '';
  if (!scheduledHours) return;
  const match = $$('#shift-blockpreset .chip').find((c) => c.dataset.val !== 'custom' && parseFloat(c.dataset.val) === scheduledHours);
  if (match) { match.classList.add('active'); }
  else {
    $('#shift-blockpreset .chip[data-val="custom"]').classList.add('active');
    custom.classList.remove('hidden'); custom.value = scheduledHours;
  }
}

function updateShiftLive() {
  const f = $('#shift-form');
  const gross = +f.gross.value || 0, tips = +f.tips.value || 0, hours = getFormHours(f);
  const miles = +f.miles.value || 0, jobs = +f.jobs.value || 0;
  const income = gross + tips;
  const settings = store.getSettings();
  const parts = [];
  const add = (label, val) => parts.push(`<span class="lm">${label} <b>${val}</b></span>`);
  if (chipValue('#shift-platform') === 'income') {
    add('Income', fmtMoney(incomeFormAmount(f)));
    if (payType() === 'hourly' && hours) add(`${fmtHM(hours)} at`, `${fmtMoney(+f.rate.value || 0)}/hr`);
  } else {
    add('Income', fmtMoney(income));
    if (hours) add('Per hour', fmtMoney(income / hours));
    if (miles) add('Per mile', fmtMoney(income / miles));
    if (jobs) add('Per delivery', fmtMoney(income / jobs));
    if (miles) add('Mileage deduction', fmtMoney(miles * settings.mileageRate));
    const fuel = store.fuelCostFor({ miles, mpg: +f.mpg.value || 0 }, settings);
    if (fuel > 0) add('Fuel, logged for you', fmtMoney(fuel));
    const sched = chipValue('#shift-platform') === 'flex' ? getScheduledHours() : 0;
    if (sched && hours) add('Block time used', `${Math.round((hours / sched) * 100)}%`);
  }
  $('#shift-live').innerHTML = parts.join('');

  // Start and finish: show the computed length (and flag overnight shifts).
  const dur = $('#time-range-dur');
  const showDur = timeMode() === 'range' && hours > 0;
  dur.classList.toggle('hidden', !showDur);
  if (showDur) dur.innerHTML = `<b>${fmtHM(hours)}</b> worked${f.endTime.value < f.startTime.value ? ', <span class="tr-night">overnight</span>' : ''}`;
}

function onSaveShift(e) {
  e.preventDefault();
  const f = e.target;
  const isFlex = chipValue('#shift-platform') === 'flex';
  const range = timeMode() === 'range';
  if (chipValue('#shift-platform') === 'income') { saveIncomeFromForm(f, range); return; }
  const data = {
    platform: chipValue('#shift-platform') || 'other',
    date: f.date.value,
    hours: getFormHours(f), gross: f.gross.value, tips: f.tips.value,
    jobs: f.jobs.value, miles: f.miles.value, mpg: f.mpg.value, notes: f.notes.value,
    // Clock times are kept only when logged as start–finish (cleared otherwise).
    startTime: range ? f.startTime.value : '',
    endTime: range ? f.endTime.value : '',
    scheduledHours: isFlex ? getScheduledHours() : 0,
    tag: isFlex ? chipValue('#shift-tag') : '',
  };
  if (!data.date) { toast('Pick a date'); return; }
  if (range && !f.startTime.value !== !f.endTime.value) { toast('Enter both start and finish times'); return; }
  if (range && f.startTime.value && f.startTime.value === f.endTime.value) { toast('Finish time must differ from start'); return; }
  if (state.editShiftId) {
    store.updateShift(state.editShiftId, data);
    toast('Shift updated');
  } else {
    // Editing an income entry but switched the platform to a gig → convert it.
    if (state.editIncomeId) store.deleteIncome(state.editIncomeId);
    const shift = store.addShift(data);
    if (state.fromPlanId) store.markPlanLogged(state.fromPlanId, 'shift', shift.id);
    toast(state.editIncomeId ? 'Converted to a shift' : state.fromPlanId ? 'Planned block logged' : 'Shift saved');
  }
  resetShiftForm();
  renderLogList();
}
function saveIncomeFromForm(f, range) {
  const hourly = payType() === 'hourly';
  const data = {
    date: f.date.value,
    source: f.source.value,
    payType: hourly ? 'hourly' : 'flat',
    amount: hourly ? 0 : f.amount.value,
    rate: hourly ? f.rate.value : 0,
    hours: hourly ? getFormHours(f) : 0,
    startTime: hourly && range ? f.startTime.value : '',
    endTime: hourly && range ? f.endTime.value : '',
    note: f.notes.value,
  };
  if (!data.date) { toast('Pick a date'); return; }
  if (!data.source.trim()) { toast('Enter a source'); return; }
  if (hourly) {
    if (range && !f.startTime.value !== !f.endTime.value) { toast('Enter both start and finish times'); return; }
    if (range && f.startTime.value && f.startTime.value === f.endTime.value) { toast('Finish time must differ from start'); return; }
    if (!(+data.rate > 0) || !(data.hours > 0)) { toast('Enter an hourly rate and time worked'); return; }
  } else if (!(+data.amount > 0)) { toast('Enter an amount'); return; }

  if (state.editIncomeId) {
    store.updateIncome(state.editIncomeId, data);
    toast('Income updated');
  } else {
    // Editing a gig shift but switched the platform to Income → convert it.
    if (state.editShiftId) store.deleteShift(state.editShiftId);
    const inc = store.addIncome(data);
    if (state.fromPlanId) store.markPlanLogged(state.fromPlanId, 'income', inc.id);
    toast(state.editShiftId ? 'Converted to income' : state.fromPlanId ? 'Planned income logged' : 'Income saved');
  }
  resetShiftForm();
  renderLogList();
}
function onSaveExpense(e) {
  e.preventDefault();
  const f = e.target;
  const data = {
    date: f.date.value, amount: f.amount.value, category: f.category.value,
    platform: chipValue('#expense-platform'), note: f.note.value,
  };
  if (!data.date || !(+data.amount > 0)) { toast('Enter a date and amount'); return; }
  if (state.editExpenseId) { store.updateExpense(state.editExpenseId, data); toast('Expense updated'); }
  else { store.addExpense(data); toast('Expense saved'); }
  resetExpenseForm();
  renderLogList();
}
function resetShiftForm() {
  const f = $('#shift-form');
  f.reset();
  f.date.value = store.todayISO();
  setTimeMode(loadTimeMode()); // back to this device's preferred time input
  setChip('#shift-platform', 'flex');
  setChip('#shift-tag', '');
  setBlockPreset(0);
  state.editShiftId = null;
  state.editIncomeId = null;
  state.fromPlanId = null;
  setPayType(loadPayType()); // also refreshes the platform UI + title
}
function resetExpenseForm() {
  const f = $('#expense-form');
  f.reset();
  f.date.value = store.todayISO();
  setChip('#expense-platform', '');
  state.editExpenseId = null;
  $('#expense-form-title').textContent = 'Add an expense';
  $('#expense-submit').textContent = 'Save expense';
}
function showShiftForm() {
  showLogForm('shift');
  showView('log');
}
function fillFormTime(f, rec) {
  if (rec.startTime && rec.endTime) {
    f.startTime.value = rec.startTime; f.endTime.value = rec.endTime;
    setTimeMode('range');
  } else {
    setTimeMode('duration');
    f.startTime.value = ''; f.endTime.value = '';
  }
  setFormHours(f, rec.hours || 0);
}
function editShift(id) {
  const s = store.getShifts().find((x) => x.id === id);
  if (!s) return;
  resetShiftForm();
  showShiftForm();
  const f = $('#shift-form');
  setChip('#shift-platform', s.platform);
  setChip('#shift-tag', s.tag || '');
  setBlockPreset(s.scheduledHours || 0);
  fillFormTime(f, s); // reopen in the time mode the shift was logged with
  f.date.value = s.date; f.gross.value = s.gross || '';
  f.tips.value = s.tips || ''; f.jobs.value = s.jobs || ''; f.miles.value = s.miles || '';
  f.mpg.value = s.mpg || ''; f.notes.value = s.notes || '';
  state.editShiftId = id;
  updateFlexUI();
  f.scrollIntoView({ block: 'start' });
}
function openIncomeForm() {
  resetShiftForm();
  showShiftForm();
  setChip('#shift-platform', 'income');
  updateFlexUI();
  $('#shift-form').scrollIntoView({ block: 'start' });
}
function editIncome(id) {
  const inc = store.getIncomes().find((x) => x.id === id);
  if (!inc) return;
  openIncomeForm();
  const f = $('#shift-form');
  state.editIncomeId = id;
  f.date.value = inc.date; f.source.value = inc.source; f.notes.value = inc.note || '';
  if (inc.payType === 'hourly') {
    setPayType('hourly');
    f.rate.value = inc.rate || '';
    fillFormTime(f, inc);
  } else {
    setPayType('flat');
    f.amount.value = inc.amount;
  }
  updateFlexUI();
}
function editExpense(id) {
  const ex = store.getExpenses().find((x) => x.id === id);
  if (!ex) return;
  showLogForm('expense');
  const f = $('#expense-form');
  f.date.value = ex.date; f.amount.value = ex.amount; f.category.value = ex.category;
  f.note.value = ex.note || ''; setChip('#expense-platform', ex.platform || '');
  state.editExpenseId = id;
  $('#expense-form-title').textContent = 'Edit expense';
  $('#expense-submit').textContent = 'Update expense';
  showView('log');
  f.scrollIntoView({ block: 'start' });
}

// One row in any record list: when, what, how much. Rows you can edit are
// buttons; the × deletes.
function listRow({ id, type, color, date, title, tag = '', meta, amount, cls = '', open, del }) {
  const main = `<span class="rec-title">${title}${tag}</span>${meta ? `<span class="rec-sub">${meta}</span>` : ''}`;
  return `<li class="record" data-id="${id}" data-type="${type}" style="--c:${color}">
    <span class="rec-date">${shortDate(date)}<small>${dowShort(date)}</small></span>
    ${open ? `<button type="button" class="rec-main">${main}</button>` : `<span class="rec-main">${main}</span>`}
    <span class="rec-amount ${cls}">${amount}</span>
    ${del ? `<button type="button" class="rec-del" data-del="${type}" data-id="${id}" aria-label="Delete">×</button>` : ''}
  </li>`;
}

function recordRow(item, type, { del = true, open = true } = {}) {
  const base = { id: item.id, type, date: item.date, del, open };
  if (type === 'shift') {
    const bits = [];
    if (item.startTime && item.endTime) bits.push(`${item.startTime}–${item.endTime}`);
    if (item.scheduledHours) bits.push(`${fmt1(item.hours)} of ${fmt1(item.scheduledHours)} h${item.hours ? ` (${Math.round((item.hours / item.scheduledHours) * 100)}%)` : ''}`);
    else if (item.hours) bits.push(`${fmt1(item.hours)} h`);
    if (item.jobs) bits.push(plural(item.jobs, 'delivery', 'deliveries'));
    if (item.miles) bits.push(`${fmt1(item.miles)} mi`);
    if (item.notes) bits.push(escapeHtml(item.notes));
    const p = platOf(item.platform);
    return listRow({ ...base, color: p.color, title: p.label, tag: tagHTML(item.tag), meta: bits.join(', '), amount: fmtMoney0(store.shiftIncome(item)) });
  }
  if (type === 'trip') {
    const dur = item.durationMs ? `, ${fmtHM(item.durationMs / 3600000)}` : '';
    return listRow({ ...base, open: false, color: 'var(--idle)', title: `${fmt1(item.miles)} miles`, meta: `Mileage deduction${dur}`, amount: fmtMoney(item.miles * store.getSettings().mileageRate) });
  }
  if (type === 'income') {
    const how = item.payType === 'hourly' ? `${fmtHM(item.hours)} at ${fmtMoney(item.rate)}/hr${item.startTime ? ` (${item.startTime}–${item.endTime})` : ''}` : '';
    return listRow({ ...base, color: INCOME_COLOR, title: escapeHtml(item.source || 'Income'), meta: [how, escapeHtml(item.note || '')].filter(Boolean).join(', '), amount: fmtMoney0(item.amount) });
  }
  const plat = item.platform && PLATFORMS[item.platform];
  const auto = item.linkedShiftId && item.category === 'Fuel';
  return listRow({
    ...base, type: 'expense', color: 'var(--spend)', title: escapeHtml(item.category),
    meta: [plat ? plat.short : '', auto ? '<span class="auto">Worked out from miles</span>' : escapeHtml(item.note || '')].filter(Boolean).join(', '),
    amount: fmtMoney(-item.amount), cls: 'neg',
  });
}

function renderLogList() {
  const list = $('#log-list'), title = $('#log-list-title');
  const trips = store.getTrips();
  // Past GPS drives are tax records, so they stay readable while there are any.
  $('#log-segmented [data-log=trip]').classList.toggle('hidden', !trips.length);
  if (state.logMode === 'trip' && !trips.length) { showLogForm('shift'); return; }
  if (state.logMode === 'shift') {
    title.textContent = 'Shifts and income';
    const rows = allIncome();
    list.innerHTML = rows.length ? rows.map((r) => recordRow(r.item, r.type)).join('')
      : '<li class="empty">Nothing logged yet. Fill in the form above and save.</li>';
  } else if (state.logMode === 'plan') {
    renderPlanList(list);
  } else if (state.logMode === 'expense') {
    title.textContent = 'Expenses';
    const exp = store.getExpenses();
    list.innerHTML = exp.length ? exp.map((e) => recordRow(e, 'expense')).join('') : '<li class="empty">No expenses logged yet.</li>';
  } else {
    title.textContent = 'Past drives';
    list.innerHTML = trips.map((t) => recordRow(t, 'trip')).join('');
  }
}

// =====================================================================
// Planner (Log, Plan): planned blocks and income with expected pay. Plans
// never count as income; they show what's coming until you tap "Log it",
// which opens the real form prefilled and links the two.
// =====================================================================
function initPlanner() {
  const f = $('#plan-form');
  bindChips('#plan-platform');
  bindChips('#plan-tag');
  $('#plan-platform').addEventListener('click', (e) => { if (e.target.closest('.chip')) updatePlanUI(); });
  // Block length: pick a length and the finish follows the start.
  $$('#plan-blockpreset .chip').forEach((c) => c.addEventListener('click', () => {
    const on = !c.classList.contains('active');
    $$('#plan-blockpreset .chip').forEach((x) => x.classList.toggle('active', on && x === c));
    applyPlanPreset();
  }));
  f.startTime.addEventListener('input', () => { applyPlanPreset(); updatePlanLive(); });
  f.endTime.addEventListener('input', () => {
    // A hand-typed finish that no longer matches the chosen length clears it.
    const len = planPresetHours();
    if (len && f.startTime.value && store.hoursBetween(f.startTime.value, f.endTime.value) !== len) {
      $$('#plan-blockpreset .chip').forEach((x) => x.classList.remove('active'));
    }
    updatePlanLive();
  });
  ['date', 'estimate'].forEach((n) => f[n].addEventListener('input', updatePlanLive));
  f.addEventListener('submit', onSavePlan);
  $('#plan-reset').addEventListener('click', () => resetPlanForm());
  f.date.value = store.todayISO();
  updatePlanUI();
}
function planPresetHours() {
  const c = $('#plan-blockpreset .chip.active');
  return c && chipValue('#plan-platform') === 'flex' ? parseFloat(c.dataset.val) : 0;
}
function applyPlanPreset() {
  const f = $('#plan-form');
  const len = planPresetHours();
  if (len && f.startTime.value) f.endTime.value = addHoursToTime(f.startTime.value, len);
  updatePlanLive();
}
function updatePlanUI() {
  const plat = chipValue('#plan-platform');
  $$('#plan-form .plan-flex').forEach((el) => el.classList.toggle('hidden', plat !== 'flex'));
  $$('#plan-form .plan-income').forEach((el) => el.classList.toggle('hidden', plat !== 'income'));
  $('#plan-time-hint').textContent = plat === 'income' ? 'optional' : '';
  updatePlanLive();
}

// Suggested pay for the plan on screen: Flex blocks at the standard $26.50/hr;
// nothing for other sources (type your own if you like).
function planSuggestion(f) {
  const plat = chipValue('#plan-platform');
  const hours = store.hoursBetween(f.startTime.value, f.endTime.value);
  if (plat === 'income' || !hours) return { value: 0, rate: 0 };
  const e = store.estimateFor({ startTime: f.startTime.value, endTime: f.endTime.value, platform: plat });
  return { value: e.estimate, rate: e.rate };
}

function updatePlanLive() {
  const f = $('#plan-form');
  const hours = store.hoursBetween(f.startTime.value, f.endTime.value);
  const dur = $('#plan-dur');
  dur.classList.toggle('hidden', !hours);
  if (hours) dur.innerHTML = `<b>${fmtHM(hours)}</b> planned${f.endTime.value < f.startTime.value ? ', <span class="tr-night">overnight</span>' : ''}`;

  const sug = planSuggestion(f);
  f.estimate.placeholder = sug.value ? String(sug.value) : 'optional';
  $('#plan-est-hint').textContent = sug.value ? `blank uses ${fmtMoney(sug.value)}, Flex's standard ${fmtMoney(sug.rate)}/hr` : '';

  // Clashes with other plans, and what this does to the week's goal.
  const est = parseFloat(f.estimate.value) || sug.value;
  const draft = { id: state.editPlanId, date: f.date.value, startTime: f.startTime.value, endTime: f.endTime.value };
  const notes = [];
  const clash = f.date.value ? store.planOverlaps(draft) : [];
  if (clash.length) notes.push(`<span class="pc-warn">Overlaps ${clash.map((p) => `${p.startTime}–${p.endTime} ${escapeHtml(planName(p))}`).join(', ')}</span>`);
  const today = store.todayISO();
  const w = store.weeklyGoalStats();
  if (est > 0 && f.date.value >= today && f.date.value >= w.start && f.date.value <= w.end) {
    let proj = w.projected + est;
    const old = state.editPlanId && store.getPlans().find((p) => p.id === state.editPlanId);
    if (old && old.date >= today && old.date <= w.end && store.planOpen(old)) proj -= old.estimate;
    notes.push(proj >= w.goal
      ? `<span class="pc-ok">This brings the week to <b>${fmtMoney0(proj)}</b>, enough for the ${fmtMoney0(w.goal)} goal.</span>`
      : `<span>This brings the week to <b>${fmtMoney0(proj)}</b>, ${fmtMoney0(w.goal - proj)} short of ${fmtMoney0(w.goal)}.</span>`);
  }
  $('#plan-check').innerHTML = notes.join('');
}

const planName = (p) => (p.platform === 'income' ? (p.source || 'Income') : platOf(p.platform).short);

function onSavePlan(e) {
  e.preventDefault();
  const f = e.target;
  const platform = chipValue('#plan-platform') || 'flex';
  const hasStart = !!f.startTime.value, hasEnd = !!f.endTime.value;
  if (!f.date.value) { toast('Pick a date'); return; }
  if (hasStart !== hasEnd) { toast('Enter both start and finish times'); return; }
  if (platform !== 'income' && !hasStart) { toast('Enter the start and finish times'); return; }
  if (hasStart && f.startTime.value === f.endTime.value) { toast('Finish time must differ from start'); return; }
  const estimate = parseFloat(f.estimate.value) || planSuggestion(f).value;
  if (!(estimate > 0)) { toast('Enter estimated earnings'); return; }
  const data = {
    date: f.date.value, platform,
    startTime: f.startTime.value, endTime: f.endTime.value,
    tag: platform === 'flex' ? chipValue('#plan-tag') : '',
    estimate, source: platform === 'income' ? f.source.value : '', note: f.note.value,
  };
  const clash = store.planOverlaps({ ...data, id: state.editPlanId });
  if (state.editPlanId) store.updatePlan(state.editPlanId, data);
  else store.addPlan(data);
  toast(clash.length ? `Plan saved. It overlaps ${clash[0].startTime}–${clash[0].endTime} ${planName(clash[0])}` : (state.editPlanId ? 'Plan updated' : 'Plan saved'));
  const keepDate = data.date; // planning a run of blocks on one day is common
  resetPlanForm();
  f.date.value = keepDate;
  updatePlanLive();
  renderLogList();
}
function resetPlanForm() {
  const f = $('#plan-form');
  f.reset();
  f.date.value = store.todayISO();
  setChip('#plan-platform', 'flex');
  setChip('#plan-tag', '');
  $$('#plan-blockpreset .chip').forEach((x) => x.classList.remove('active'));
  state.editPlanId = null;
  $('#plan-form-title').textContent = 'Plan work';
  $('#plan-submit').textContent = 'Save plan';
  updatePlanUI();
}
function editPlan(id) {
  const p = store.getPlans().find((x) => x.id === id);
  if (!p) return;
  resetPlanForm();
  showLogForm('plan');
  const f = $('#plan-form');
  state.editPlanId = id;
  setChip('#plan-platform', p.platform);
  setChip('#plan-tag', p.tag || '');
  const preset = $$('#plan-blockpreset .chip').find((c) => parseFloat(c.dataset.val) === p.hours);
  if (p.platform === 'flex' && preset) preset.classList.add('active');
  f.date.value = p.date; f.startTime.value = p.startTime; f.endTime.value = p.endTime;
  f.estimate.value = p.estimate || ''; f.source.value = p.source || ''; f.note.value = p.note || '';
  $('#plan-form-title').textContent = 'Edit plan';
  $('#plan-submit').textContent = 'Update plan';
  updatePlanUI();
  f.scrollIntoView({ block: 'start' });
}

// ---- "Log this block?" prompt (Home) ----
// Once a planned block has started and isn't logged, Home asks: Log it (opens
// the shift form prefilled), Later (30 min), or Didn't work it (marks the plan
// skipped — synced, so no other device asks either).
const SNOOZE_KEY = 'gigtracker.dueSnooze';
let dueId = null;
function readSnoozes() {
  let m = {};
  try { m = JSON.parse(localStorage.getItem(SNOOZE_KEY) || '{}'); } catch { /* ignore */ }
  const now = Date.now();
  for (const k of Object.keys(m)) if (m[k] <= now) delete m[k];
  return m;
}
function snoozePlans(ids, minutes) {
  const m = readSnoozes();
  for (const id of ids) m[id] = Date.now() + minutes * 60000;
  try { localStorage.setItem(SNOOZE_KEY, JSON.stringify(m)); } catch { /* ignore */ }
}
function duePlans() {
  const sn = readSnoozes();
  return store.plansToLog().filter((p) => !sn[p.id]);
}
function hideDue() {
  dueId = null;
  $('#due-sheet').classList.add('hidden');
}
function checkDue() {
  const sheet = $('#due-sheet');
  if (activeView() !== 'dashboard' || document.hidden) { hideDue(); return; }
  const due = duePlans();
  if (!due.length) { hideDue(); return; }
  const p = due[0];
  const fresh = dueId !== p.id;
  dueId = p.id;
  const today = store.todayISO();
  const yest = store.isoDate(new Date(Date.now() - 86400000));
  let when = p.date === today ? 'Today' : p.date === yest ? 'Yesterday' : friendlyDate(p.date);
  // Still inside the planned window: say so (you may well be done early).
  if (p.startTime && p.endTime) {
    const d = new Date();
    const nowMin = d.getHours() * 60 + d.getMinutes();
    const [s, e] = [p.startTime, p.endTime].map((t) => +t.slice(0, 2) * 60 + +t.slice(3));
    const end = e <= s ? e + 1440 : e;
    const elapsed = p.date === today ? nowMin - s : p.date === yest ? nowMin + 1440 - s : Infinity;
    if (elapsed >= 0 && elapsed < end - s) when += `, in progress until ${p.endTime}`;
  }
  const name = p.platform === 'income' ? (p.source || 'Income') : platOf(p.platform).label;
  $('#due-body').innerHTML = `
    <p class="muted">${when}</p>
    <p class="due-time">${p.startTime ? `${p.startTime}–${p.endTime}` : 'Any time'}</p>
    <p>${escapeHtml(name)}${p.hours ? `, ${fmtHM(p.hours)}` : ''}${p.note ? `, ${escapeHtml(p.note)}` : ''} ${tagHTML(p.tag)}</p>
    ${p.estimate ? `<p><b>${fmtMoney0(p.estimate)}</b> planned</p>` : ''}`;
  $('#due-count').textContent = due.length > 1 ? `1 of ${due.length}` : '';
  sheet.classList.remove('hidden');
  if (fresh) setTimeout(() => $('#due-sheet .due-log')?.focus({ preventScroll: true }), 50);
}
function initDuePrompt() {
  const sheet = $('#due-sheet');
  if (!sheet) return;
  sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-due]');
    if (!b || !dueId) return;
    const id = dueId;
    const act = b.dataset.due;
    if (act === 'log') {
      snoozePlans([id], 15); // don't re-ask the moment you come back mid-form
      hideDue();
      logPlan(id);
    } else if (act === 'later') {
      snoozePlans(duePlans().map((p) => p.id), 30);
      hideDue();
      toast('I’ll ask again in 30 minutes');
    } else if (act === 'skip') {
      store.skipPlan(id); // re-render + checkDue() run from the change listener
      toast('Marked as not worked');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dueId) sheet.querySelector('[data-due="later"]').click();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDue(); });
  setInterval(checkDue, 60000);
  checkDue();
}

function logPlan(id) {
  const p = store.getPlans().find((x) => x.id === id);
  if (!p) return;
  resetShiftForm();
  showLogForm('shift');
  showView('log');
  state.fromPlanId = id;
  const f = $('#shift-form');
  setChip('#shift-platform', p.platform);
  if (p.platform === 'income') {
    f.source.value = p.source || '';
    setPayType('flat');
    f.amount.value = p.estimate || '';
  } else {
    f.gross.value = p.platform === 'flex' ? (store.flexPay(p.hours || store.hoursBetween(p.startTime, p.endTime)) || '') : '';
    if (p.platform === 'flex') { setChip('#shift-tag', p.tag || ''); setBlockPreset(p.hours || 0); }
    if (p.startTime && p.endTime) fillFormTime(f, p);
  }
  f.date.value = p.date;
  f.notes.value = p.note || '';
  updateFlexUI();
  toast('Set your actual pay and times, then save');
  f.scrollIntoView({ block: 'start' });
}

const PLAN_STATUS = { logged: 'Logged', skipped: 'Not worked', missed: 'Missed', today: 'Today', upcoming: '' };
function planRow(p, today) {
  const st = store.planStatus(p, today);
  let amount = p.estimate ? `${fmtMoney0(p.estimate)}<small>planned</small>` : '–<small>no amount</small>';
  if (st === 'logged') {
    const rec = p.loggedType === 'income' ? store.getIncomes().find((x) => x.id === p.loggedId) : store.getShifts().find((x) => x.id === p.loggedId);
    const actual = rec ? (p.loggedType === 'income' ? rec.amount : store.shiftIncome(rec)) : 0;
    amount = `${fmtMoney0(actual)}${p.estimate ? `<small>${fmtMoney0(p.estimate)} planned</small>` : ''}`;
  }
  const color = p.platform === 'income' ? INCOME_COLOR : platOf(p.platform).color;
  const name = p.platform === 'income' ? planName(p) : platOf(p.platform).label;
  const sub = [escapeHtml(name), p.hours ? fmtHM(p.hours) : '', escapeHtml(p.note || '')].filter(Boolean).join(', ');
  const canLog = st === 'today' || st === 'missed' || st === 'skipped';
  return `<li class="record plan-row st-${st}" data-id="${p.id}" data-type="plan" style="--c:${color}">
    <button type="button" class="rec-main"><span class="rec-title">${p.startTime ? `${p.startTime}–${p.endTime}` : 'Any time'}${tagHTML(p.tag)}${PLAN_STATUS[st] ? ` <span class="pill st-${st}">${PLAN_STATUS[st]}</span>` : ''}</span><span class="rec-sub">${sub}</span></button>
    <span class="rec-amount">${amount}</span>
    ${canLog ? `<button type="button" class="btn small plan-log" data-log-plan="${p.id}">Log it</button>` : ''}
    <button type="button" class="rec-del" data-del="plan" data-id="${p.id}" aria-label="Delete">×</button>
  </li>`;
}

// Agenda: last 7 days (to catch missed/logged) through everything ahead,
// grouped by day with each day's planned total.
function renderPlanList(list) {
  const today = store.todayISO();
  const from = store.isoDate(new Date(Date.now() - 7 * 86400000));
  const plans = store.getPlans().filter((p) => p.date >= from);
  $('#log-list-title').textContent = 'Planned work';
  if (!plans.length) {
    list.innerHTML = '<li class="empty">Nothing planned yet. Plan your next blocks above to see how far they get you.</li>';
    return;
  }
  const byDay = new Map();
  plans.forEach((p) => { if (!byDay.has(p.date)) byDay.set(p.date, []); byDay.get(p.date).push(p); });
  let html = '';
  for (const [date, ps] of byDay) {
    const open = ps.filter((p) => store.planOpen(p) && p.date >= today).reduce((a, p) => a + p.estimate, 0);
    html += `<li class="plan-day${date === today ? ' is-today' : ''}"><span>${friendlyDate(date)}${date === today ? ', today' : ''}</span>${open ? `<b>${fmtMoney0(open)} planned</b>` : ''}</li>`;
    html += ps.map((p) => planRow(p, today)).join('');
  }
  list.innerHTML = html;
}

// event delegation for lists (edit on row, delete on ×)
document.addEventListener('click', (e) => {
  const logBtn = e.target.closest('[data-log-plan]');
  if (logBtn) { logPlan(logBtn.dataset.logPlan); return; }
  const del = e.target.closest('[data-del]');
  if (del) {
    const { del: type, id } = del.dataset;
    if (!confirm('Delete this entry?')) return;
    if (type === 'shift') store.deleteShift(id);
    else if (type === 'expense') store.deleteExpense(id);
    else if (type === 'income') store.deleteIncome(id);
    else if (type === 'plan') store.deletePlan(id);
    else store.deleteTrip(id);
    toast('Deleted'); // the change listener re-renders
    return;
  }
  const main = e.target.closest('button.rec-main');
  const row = main && main.closest('.record');
  if (!row) return;
  const { type, id } = row.dataset;
  if (type === 'shift') editShift(id);
  else if (type === 'expense') editExpense(id);
  else if (type === 'income') editIncome(id);
  else if (type === 'plan') editPlan(id);
});

// =====================================================================
// Goals
// =====================================================================
function renderGoals() {
  renderGoalCard($('#month-goal'), store.monthlyGoalStats(), 'month');
  renderGoalCard($('#week-goal'), store.weeklyGoalStats(), 'week');
  summit.renderSavings();
  summit.renderMilestones();
  renderTrajectory();
  renderWeeks();
  const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 59);
  const rows = allIncome(store.isoDate(cutoff));
  $('#ledger').innerHTML = rows.length ? rows.map((r) => recordRow(r.item, r.type)).join('')
    : '<li class="empty">No income in the last 60 days.</li>';
}

// Meet a goal early and the rest of the period is earned days off; money logged
// on those days rolls over and lowers the next period's goal.
function renderGoalCard(el, g, unit) {
  const notes = [];
  if (g.carryIn > 0) notes.push(`${fmtMoney0(g.carryIn)} rolled over from last ${unit}, so the goal is down from ${fmtMoney0(g.baseGoal)}.`);
  if (g.met && g.daysOff > 0) notes.push(`The next ${plural(g.daysOff, 'day')} ${g.daysOff === 1 ? 'is a day' : 'are days'} off if you want ${g.daysOff === 1 ? 'it' : 'them'}. Anything you earn then counts toward next ${unit}.`);
  if (g.banked > 0) notes.push(`${fmtMoney0(g.banked)} earned after the goal will lower next ${unit}'s.`);
  if (!g.met && g.projMet) notes.push(`Your plan reaches it ${g.projMetOn === store.todayISO() ? 'today' : `on ${unit === 'week' ? dowLong(g.projMetOn) : shortDate(g.projMetOn)}`}.`);
  else if (!g.met && g.planned > 0) notes.push(`With planned work you'd reach ${fmtMoney0(g.projected)}, ${fmtMoney0(g.shortfall)} short.`);
  const editing = state.editGoal === unit;
  const typed = editing ? $('input', el)?.value : null;
  el.className = `card goal${g.met ? ' is-met' : ''}`;
  el.innerHTML = `
    <div class="card-head"><h2>${unit === 'week' ? 'Weekly goal' : 'Monthly goal'}</h2><button type="button" class="btn small" data-goal-edit="${unit}" aria-expanded="${editing}">${editing ? 'Cancel' : 'Change'}</button></div>
    ${editing ? `<form class="goal-form" data-goal-form="${unit}"><label for="goal-${unit}">New ${unit === 'week' ? 'weekly' : 'monthly'} amount ($)</label><div class="goal-in"><input type="number" id="goal-${unit}" min="1" step="1" inputmode="numeric" value="${typed ?? g.baseGoal}" /><button type="submit" class="btn primary">Save</button></div></form>` : ''}
    <p class="goal-amt"><b>${fmtMoney0(g.earned)}</b> <span>of ${fmtMoney0(g.goal)}</span></p>
    ${goalBar(g)}
    <p class="goal-msg">${goalLineShort(g, unit)}</p>
    ${notes.map((n) => `<p class="goal-note">${n}</p>`).join('')}`;
}
function goalLineShort(g, unit) {
  if (g.met) return goalLine(g, unit);
  if (g.daysLeft === 0) return `${fmtMoney0(g.remaining)} more today, the last day of the ${unit}.`;
  return `${fmtMoney0(g.remaining)} more by ${unit === 'week' ? dowLong(g.end) : shortDate(g.end)}.`;
}
function initGoals() {
  const view = $('#view-goals');
  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-goal-edit]');
    if (!b) return;
    const unit = b.dataset.goalEdit;
    state.editGoal = state.editGoal === unit ? null : unit;
    renderGoals();
    if (state.editGoal) { const i = $(`#goal-${unit}`); i.focus(); i.select(); }
  });
  view.addEventListener('submit', (e) => {
    const f = e.target.closest('[data-goal-form]');
    if (!f) return;
    e.preventDefault();
    const unit = f.dataset.goalForm;
    const v = $('input', f).value;
    if (!(+v > 0)) { toast('Enter an amount'); return; }
    state.editGoal = null;
    store.setGoal(unit, v);
    renderGoals();
    toast(`${unit === 'week' ? 'Weekly' : 'Monthly'} goal is now ${fmtMoney0(+v)}`);
  });
  $('#goals-add-plan').addEventListener('click', () => { resetPlanForm(); showLogForm('plan'); showView('log'); });
}

// This week and next, day by day: earned as solid bars, planned as dashed ones.
function renderTrajectory() {
  const today = store.todayISO();
  const start = store.isoDate(store.startOfWeek(new Date()));
  const endD = parseISO(start); endD.setDate(endD.getDate() + 13);
  const end = store.isoDate(endD);
  const days = store.trajectory(start, end, today);
  const series = [
    { key: 'actual', label: 'Earned', color: 'var(--earned)' },
    { key: 'planned', label: 'Planned', color: 'var(--earned)', planned: true },
  ];
  charts.barChart($('#traj-chart'), days.map((d) => ({
    label: String(parseISO(d.date).getDate()), strong: d.date === today,
    title: friendlyDate(d.date), values: { actual: d.actual, planned: d.planned },
  })), series, {});
  charts.legend($('#traj-legend'), series);
  const n = store.getPlans().filter((p) => p.date >= today && p.date <= end && store.planOpen(p)).length;
  const planned = days.reduce((a, d) => a + d.planned, 0);
  $('#traj-sum').innerHTML = n ? `<b>${fmtMoney0(planned)}</b> planned across ${plural(n, 'block')} through ${friendlyDate(end)}.` : 'Nothing planned for these two weeks yet.';
}

// Income per week for the last 8 weeks, empty weeks included.
function renderWeeks() {
  const start = store.startOfWeek(new Date());
  const goal = store.getGoals().weekly;
  const data = Array.from({ length: 8 }, (_, i) => {
    const a = new Date(start); a.setDate(a.getDate() - 7 * (7 - i));
    const b = new Date(a); b.setDate(b.getDate() + 6);
    const total = store.dailyTotals(store.isoDate(a), store.isoDate(b)).reduce((x, d) => x + d.total, 0);
    return { label: `${a.getMonth() + 1}/${a.getDate()}`, title: `Week of ${shortDate(store.isoDate(a))}`, strong: i === 7, values: { t: total }, color: total >= goal ? 'var(--go)' : 'var(--earned)' };
  });
  charts.barChart($('#weeks-chart'), data, [{ key: 't', label: 'Income', color: 'var(--earned)' }], { refLine: { value: goal, label: `Goal ${fmtMoney0(goal)}` } });
}

// =====================================================================
// Trends
// =====================================================================
function renderTrends() {
  const shifts = store.getShifts();
  const expenses = store.getExpenses();
  const incomes = store.getIncomes();
  renderTaxSummary();

  // Weekly net, all income, against the weekly goal.
  const weeks = groupByWeek(shifts, expenses, incomes, 8);
  const weekGoal = store.getGoals().weekly;
  charts.barChart($('#chart-weekly-net'),
    weeks.map((w) => ({ label: w.label, title: `Week of ${w.label}`, values: { net: Math.max(0, w.net) }, color: w.net >= weekGoal ? 'var(--go)' : 'var(--earned)' })),
    [{ key: 'net', label: 'Net', color: 'var(--earned)' }],
    { empty: 'Not enough data yet.', refLine: { value: weekGoal, label: `Goal ${fmtMoney0(weekGoal)}` } });
  $('#trend-net-note').textContent = weeks.length ? 'All income, after expenses' : '';

  const months = groupByMonth(shifts, expenses, incomes, 6);
  const ie = [{ key: 'income', label: 'Income', color: 'var(--earned)' }, { key: 'exp', label: 'Expenses', color: 'var(--spend)' }];
  charts.barChart($('#chart-income-expense'), months.map((m) => ({ label: m.label, values: { income: m.income, exp: m.expense } })), ie, { empty: 'Not enough data yet.', grouped: true });
  charts.legend($('#ie-legend'), months.length ? ie : []);

  // Gig rates: gig shifts only.
  const gigWeeks = weeks.filter((w) => w.hours > 0);
  const rates = gigWeeks.map((w) => w.gig / w.hours);
  $('#hourly-latest').textContent = rates.length ? fmtMoney(rates[rates.length - 1]) : '';
  charts.lineChart($('#chart-hourly'), gigWeeks.map((w, i) => ({ label: w.label, title: `Week of ${w.label}`, values: { rate: rates[i] } })),
    [{ key: 'rate', label: 'Per hour', color: 'var(--earned)' }], { empty: 'Log hours with a shift to see this.' });

  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const order = store.getSettings().weekStart === 0 ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 0];
  const sums = Array(7).fill(0), counts = Array(7).fill(0);
  shifts.forEach((s) => { const d = parseISO(s.date).getDay(); sums[d] += store.shiftIncome(s); counts[d]++; });
  const avg = (i) => (counts[i] ? sums[i] / counts[i] : 0);
  const best = order.reduce((a, i) => (avg(i) > avg(a) ? i : a), order[0]);
  $('#dow-best').textContent = avg(best) ? `${DOW[best]} is highest at ${fmtMoney0(avg(best))}` : '';
  charts.barChart($('#chart-dow'), shifts.length ? order.map((i) => ({ label: DOW[i], values: { avg: avg(i) } })) : [],
    [{ key: 'avg', label: 'Average shift', color: 'var(--earned)' }], { empty: 'Log shifts across the week to see this.' });

  // Flex pay by block type
  const byTag = store.flexByTag(shifts).sort((a, b) => b.perHour - a.perHour);
  $('#flex-tag-card').classList.toggle('hidden', !byTag.length);
  hbars($('#flex-tag-list'), byTag.map((t) => ({
    name: t.tag, value: t.perHour, color: 'var(--flex)',
    note: [plural(t.count, 'block'), `${fmtMoney0(t.perBlock)} each`, t.effPct ? `${Math.round(t.effPct)}% of block time used` : ''].filter(Boolean).join(', '),
  })), '', fmtMoney);
}

function groupIncome(shifts, expenses, incomes, n, keyOf, labelOf) {
  const map = new Map();
  const at = (k) => { if (!map.has(k)) map.set(k, { income: 0, gig: 0, expense: 0, hours: 0 }); return map.get(k); };
  shifts.forEach((s) => { const o = at(keyOf(s.date)); const v = store.shiftIncome(s); o.income += v; if (s.hours > 0) { o.gig += v; o.hours += s.hours; } });
  incomes.forEach((i) => { at(keyOf(i.date)).income += store.num(i.amount); });
  expenses.forEach((e) => { at(keyOf(e.date)).expense += e.amount; });
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-n)
    .map(([key, v]) => ({ key, label: labelOf(key), ...v, net: v.income - v.expense }));
}
const groupByWeek = (s, e, i, n) => groupIncome(s, e, i, n, (iso) => store.isoDate(store.startOfWeek(parseISO(iso))), (k) => fmtDate(k, { month: 'numeric', day: 'numeric' }));
const groupByMonth = (s, e, i, n) => groupIncome(s, e, i, n, (iso) => iso.slice(0, 7), monthLabel);

// =====================================================================
// Settings + backup
// =====================================================================
function fillSettings() {
  const s = store.getSettings();
  $('#set-mileage').value = s.mileageRate;
  $('#set-taxrate').value = Math.round(s.taxRate * 100);
  $('#set-fuelprice').value = s.fuelPrice;
  $('#set-mpg').value = s.mpg;
  $('#set-weekstart').value = String(s.weekStart);
}
function initSettings() {
  fillSettings();
  const on = (id, patch) => $(id).addEventListener('change', (e) => { store.updateSettings(patch(parseFloat(e.target.value) || 0)); updateShiftLive(); toast('Saved'); });
  on('#set-mileage', (v) => ({ mileageRate: v }));
  on('#set-taxrate', (v) => ({ taxRate: v / 100 }));
  on('#set-fuelprice', (v) => ({ fuelPrice: v }));
  on('#set-mpg', (v) => ({ mpg: v }));
  on('#set-weekstart', (v) => ({ weekStart: v }));

  $('#export-json').addEventListener('click', () => download('summit-backup.json', store.exportJSON(), 'application/json'));
  $('#export-csv').addEventListener('click', exportIncomeCSV);
  $('#import-json-file').addEventListener('change', onImportJSON);
  $('#clear-all').addEventListener('click', () => {
    const synced = sync.getSyncState().signedIn;
    if (!confirm(`Erase everything: income, expenses, plans, savings goals and milestones${synced ? ', on every synced device too' : ''}? Download a backup first if you're unsure. This can't be undone.`)) return;
    store.clearAll(); fillSettings(); toast('All data erased');
  });
}

// ---- cloud sync UI (Settings → Cloud sync) ----
function parseFirebaseConfig(txt) {
  const m = txt.match(/\{[\s\S]*\}/);
  const objText = m ? m[0] : txt;
  try { return JSON.parse(objText); } catch { /* fall through */ }
  // tolerate a JS object literal (unquoted keys, single quotes, trailing commas)
  return (new Function('return (' + objText + ')'))();
}

// Claude plugins. Each is one file with a card in a view; Settings → Claude
// switches them on and off. What a plugin is given to work with:
claude.registerPlugin(weeklySummary);
const claudeCtx = () => ({ store, ask: claude.ask, toast, fmtMoney, fmtMoney0, escapeHtml });
// Add / refresh the cards of whatever is installed in the view on screen.
const mountClaude = (view) => claude.mountPlugins(view, claudeCtx());

// Settings → Claude: the Anthropic API key (this device only) + feature switches.
function initClaudeSettings() {
  const input = $('#vision-key'), status = $('#vision-status'), pill = $('#vision-pill');
  const show = (msg = '') => {
    const on = claude.hasKey();
    pill.textContent = on ? 'On' : 'Off';
    pill.className = `pill${on ? ' ok' : ''}`;
    input.value = '';
    input.placeholder = on ? 'Key saved. Paste a new one to replace it' : 'sk-ant-…';
    status.textContent = msg || (on ? 'Claude features are on for this device.' : '');
    claude.renderFeatureList($('#claude-features'), escapeHtml);
  };
  $('#vision-save').addEventListener('click', async () => {
    const key = input.value.trim();
    if (!key && !claude.hasKey()) { status.textContent = 'Paste your key first. You can create one in the Anthropic Console, under API keys.'; return; }
    const prev = claude.getApiKey();
    if (key) claude.setApiKey(key);
    status.textContent = 'Checking the key…';
    try {
      await claude.testKey();
      show('The key works. Claude features are on.');
    } catch (err) {
      claude.setApiKey(prev); // keep the old key if the new one fails
      show(err.message || String(err));
    }
  });
  $('#vision-remove').addEventListener('click', () => { claude.setApiKey(''); show('Key removed from this device.'); });
  show();
}

function initSyncUI() {
  if (!$('#sync-card')) return;
  const err = $('#sync-error');
  const showErr = (msg) => { err.textContent = msg || ''; err.classList.toggle('hidden', !msg); };

  $('#sync-guide-toggle').addEventListener('click', (e) => { e.preventDefault(); $('#sync-guide').classList.toggle('hidden'); });
  $('#sync-change-config').addEventListener('click', (e) => { e.preventDefault(); $('#sync-config-field').classList.remove('hidden'); });
  $('#sync-email-toggle').addEventListener('click', (e) => { e.preventDefault(); $('#sync-email-box').classList.toggle('hidden'); });

  $('#sync-save-config').addEventListener('click', async () => {
    const txt = $('#sync-config').value.trim();
    if (!txt) { showErr('Paste your Firebase config first.'); return; }
    let cfg;
    try { cfg = parseFirebaseConfig(txt); } catch { showErr('Couldn’t read that config. Paste the whole firebaseConfig object.'); return; }
    if (!cfg || !cfg.apiKey || !cfg.projectId) { showErr('Config is missing apiKey / projectId.'); return; }
    showErr('');
    await sync.configureSync(cfg);
    toast('Config saved. Now sign in');
  });

  $('#sync-google').addEventListener('click', async () => {
    showErr('');
    try { await sync.signInGoogle(); toast('Signed in'); }
    catch (e) { showErr(sync.getSyncState().error || e.message || 'Sign-in failed'); }
  });
  const doAuth = async (which) => {
    const email = $('#sync-email').value.trim();
    const pass = $('#sync-pass').value;
    if (!email || !pass) { showErr('Enter your email and password.'); return; }
    showErr('');
    try { await sync[which](email, pass); $('#sync-pass').value = ''; toast('Signed in'); }
    catch (e) { showErr(sync.getSyncState().error || e.message || 'Sign-in failed'); }
  };
  $('#sync-signin').addEventListener('click', () => doAuth('signIn'));
  $('#sync-signup').addEventListener('click', () => doAuth('signUp'));
  $('#sync-now').addEventListener('click', async () => { await sync.syncNow(); });
  $('#sync-raycast').addEventListener('click', async () => {
    const key = sync.getConnectionKey();
    if (!key) { showErr('Sign in to cloud sync first.'); return; }
    try { await navigator.clipboard.writeText(key); toast('Key copied. Treat it like a password'); }
    catch { window.prompt('Copy your connection key (keep it private):', key); }
  });
  // The Apps Script that exports plans to Google Calendar, with the key filled in.
  // Loaded ahead of the tap: copying has to happen inside it.
  let calScript = '';
  const loadCalScript = async () => {
    if (calScript) return;
    try { const r = await fetch('./calendar/summit-calendar.js'); if (r.ok) calScript = await r.text(); } catch { /* offline: the next try loads it */ }
  };
  $('#gcal-copy').addEventListener('click', async () => {
    const key = sync.getConnectionKey();
    if (!key) { toast('Sign in to cloud sync first'); return; }
    if (!calScript) { await loadCalScript(); toast(calScript ? 'Ready. Tap Copy script again' : 'Couldn’t load the script. Check your connection'); return; }
    try { await navigator.clipboard.writeText(calScript.replace('PASTE_YOUR_KEY', key)); toast('Script copied. It has your key, so don’t share it'); }
    catch { toast('Couldn’t copy. Allow clipboard access and try again'); }
  });
  $('#sync-signout').addEventListener('click', async () => { try { await sync.signOutSync(); toast('Signed out of sync'); } catch { /* ignore */ } });

  const STATUS = { idle: 'Signed out', loading: 'Connecting…', syncing: 'Syncing…', synced: 'Synced', offline: 'Offline. It will sync when you’re back online.', error: 'Error' };
  const PILL_TXT = { idle: '', loading: 'Connecting', syncing: 'Syncing', synced: 'On', offline: 'Offline', error: 'Error' };
  const PILL = { idle: '', loading: 'busy', syncing: 'busy', synced: 'ok', offline: 'busy', error: 'err' };
  const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  sync.onSyncState((st) => {
    let pillText = 'Off', pillCls = '';
    if (st.signedIn) { pillText = PILL_TXT[st.status] || 'On'; pillCls = PILL[st.status] || 'ok'; }
    else if (st.configured) { pillText = st.status === 'error' ? 'Error' : 'Sign in'; pillCls = st.status === 'error' ? 'err' : ''; }
    $('#sync-pill').textContent = pillText;
    $('#sync-pill').className = 'pill ' + pillCls;

    $('#sync-config-field').classList.toggle('hidden', st.configured);
    $('#sync-auth').classList.toggle('hidden', !st.configured || st.signedIn);
    $('#sync-account').classList.toggle('hidden', !st.signedIn);
    $('#gcal-card').classList.toggle('hidden', !st.signedIn);
    if (st.signedIn) loadCalScript();
    $('#sync-change-wrap').classList.toggle('hidden', st.builtIn);
    $('#sync-account-email').textContent = st.email || '';
    $('#sync-status-text').textContent = (STATUS[st.status] || '') + (st.lastSync && st.status === 'synced' ? ` at ${hhmm(st.lastSync)}` : '');
    showErr(st.error || '');
  });
}

function exportIncomeCSV() {
  const rows = [['date', 'type', 'source', 'start', 'finish', 'hours', 'gross', 'tips', 'income', 'jobs', 'miles', 'notes']];
  for (const { item: x, type } of allIncome()) {
    rows.push(type === 'shift'
      ? [x.date, 'gig', platOf(x.platform).label, x.startTime || '', x.endTime || '', x.hours, x.gross, x.tips, store.shiftIncome(x), x.jobs, x.miles, x.notes || '']
      : [x.date, 'other', x.source, x.startTime || '', x.endTime || '', x.hours || '', '', '', x.amount, '', '', x.note || '']);
  }
  download('summit-income.csv', toCSV(rows), 'text/csv');
}
const toCSV = (rows) => rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\n');

function onImportJSON(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const merge = confirm('OK adds the backup to what you have now.\nCancel replaces everything with the backup.');
      store.importJSON(String(reader.result), { merge });
      fillSettings();
      toast('Backup restored');
    } catch (err) { toast('That file isn’t a Summit backup'); }
  };
  reader.readAsText(file);
  e.target.value = '';
}

function download(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Downloaded');
}

// ---- PWA install ----
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); deferredPrompt = e;
  $('#install-btn').classList.remove('hidden');
});
function initInstall() {
  $('#install-btn').addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    $('#install-btn').classList.add('hidden');
  });
}

// ---- utils ----
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// =====================================================================
// Tax summary (Trends)
// =====================================================================
function initTaxSummary() {
  if (!$('#tax-summary-card')) return;
  $('#tax-year').addEventListener('change', renderTaxSummary);
  $('#tax-export-csv').addEventListener('click', exportTaxCSV);
  $('#tax-print').addEventListener('click', printTaxSummary);
}
function currentTaxYear() {
  const sel = $('#tax-year');
  return (sel && sel.value) || String(new Date().getFullYear());
}
function taxRowsHTML(t) {
  const row = (label, val, cls = '') => `<div class="tax-row ${cls}"><span class="tr-label">${label}</span><span class="tr-val">${val}</span></div>`;
  const cats = Object.entries(t.byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => row(escapeHtml(c), fmtMoney(v), 'sub')).join('');
  return `<div class="tax-rows">
    <div class="tax-subhead">Income</div>
    ${row('Gig base pay', fmtMoney(t.gigGross))}
    ${row('Gig tips', fmtMoney(t.gigTips))}
    ${row('Other income', fmtMoney(t.manualIncome))}
    ${row('Total income', fmtMoney(t.totalIncome), 'total')}
    <div class="tax-subhead">Deductions</div>
    ${row(`Standard mileage <small>(${fmt1(t.miles)} mi × ${fmtMoney(t.mileageRate)})</small>`, fmtMoney(t.mileageDeduction))}
    ${row('Actual expenses', fmtMoney(t.expenseTotal))}
    ${cats}
    ${row('Deduction applied <small>(larger)</small>', fmtMoney(t.deduction), 'total')}
    <div class="tax-subhead">Estimated tax</div>
    ${row('Taxable profit', fmtMoney(t.taxable))}
    ${row(`Estimated tax <small>(${Math.round(t.taxRate * 100)}%)</small>`, fmtMoney(t.estTax), 'total')}
    ${row('Set aside per quarter', fmtMoney(t.quarterly), 'total accent')}
  </div>`;
}
function renderTaxSummary() {
  const sel = $('#tax-year');
  if (!sel) return;
  const years = store.dataYears();
  const cur = sel.value || String(new Date().getFullYear());
  sel.innerHTML = years.map((y) => `<option value="${y}"${y === cur ? ' selected' : ''}>${y}</option>`).join('');
  $('#tax-summary-body').innerHTML = taxRowsHTML(store.taxSummary(sel.value || cur));
}
function exportTaxCSV() {
  const t = store.taxSummary(currentTaxYear());
  const rows = [['Section', 'Item', 'Amount']];
  rows.push(['Income', 'Gig base pay', t.gigGross.toFixed(2)]);
  rows.push(['Income', 'Gig tips', t.gigTips.toFixed(2)]);
  rows.push(['Income', 'Other income', t.manualIncome.toFixed(2)]);
  rows.push(['Income', 'Total income', t.totalIncome.toFixed(2)]);
  rows.push(['Deductions', `Standard mileage (${t.miles} mi @ ${t.mileageRate})`, t.mileageDeduction.toFixed(2)]);
  Object.entries(t.byCat).forEach(([c, v]) => rows.push(['Expenses', c, v.toFixed(2)]));
  rows.push(['Deductions', 'Actual expenses total', t.expenseTotal.toFixed(2)]);
  rows.push(['Deductions', 'Deduction applied (larger)', t.deduction.toFixed(2)]);
  rows.push(['Tax', 'Taxable profit', t.taxable.toFixed(2)]);
  rows.push(['Tax', `Estimated tax (${Math.round(t.taxRate * 100)}%)`, t.estTax.toFixed(2)]);
  rows.push(['Tax', 'Set aside per quarter', t.quarterly.toFixed(2)]);
  download(`summit-tax-${t.year}.csv`, toCSV(rows), 'text/csv');
}
function printTaxSummary() {
  const t = store.taxSummary(currentTaxYear());
  const w = window.open('', '_blank');
  if (!w) { toast('Allow pop-ups to print'); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Summit tax summary ${t.year}</title>
    <style>
      body{font-family:-apple-system,Arial,sans-serif;max-width:640px;margin:32px auto;padding:0 20px;color:#111}
      h1{font-size:20px;margin:0 0 4px}.sub{color:#666;font-size:13px;margin:0 0 20px}
      .tax-subhead{font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:#888;margin:18px 0 4px}
      .tax-row{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid #eee;font-size:14px}
      .tax-row.total{font-weight:800}.tax-row.sub .tr-label{padding-left:12px;color:#666;font-size:13px}
      .tr-val{font-variant-numeric:tabular-nums}.disc{color:#888;font-size:11px;margin-top:18px;line-height:1.5}
    </style></head><body>
    <h1>Tax summary, ${t.year}</h1>
    <p class="sub">Made with Summit on ${new Date().toLocaleDateString()}. Estimate only.</p>
    ${taxRowsHTML(t)}
    <p class="disc">An estimate, not tax advice. Deduct the larger of the standard mileage rate or actual vehicle expenses (not both); other business expenses are separate. Confirm with a tax professional.</p>
    </body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

// =====================================================================
// Boot
// =====================================================================
function boot() {
  // Always open at the top (a reopened PWA shouldn't restore a mid-page scroll).
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.scrollTo(0, 0);
  initTime24();
  store.migrateFlexRate();
  summit.initSummit({ fmtMoney, fmtMoney0, escapeHtml, toast, showView });
  initForms();
  initGoals();
  initSettings();
  initSyncUI();
  initClaudeSettings();
  initDuePrompt();
  initInstall();
  initTaxSummary();
  initDesk({ tagHTML, fmtMoney, fmtMoney0, fmt1, fmtHM, escapeHtml, toast, showView, editShift, editIncome, logPlan });
  setChip('#shift-platform', 'flex');
  renderDashboard();
  renderLogList();
  const setDate = () => { $('#hdr-date').textContent = friendlyDate(store.todayISO()); };
  setDate();

  // Charts are drawn to the pixel, so redraw when the width changes.
  let lastW = window.innerWidth, t = null;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastW) return; // phone toolbars change the height only
    lastW = window.innerWidth;
    clearTimeout(t); t = setTimeout(() => renderView(activeView()), 120);
  });
  // Left open overnight: move on to the new day.
  let day = store.todayISO();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || store.todayISO() === day) return;
    day = store.todayISO(); setDate(); renderView(activeView());
  });

  // Re-render whatever view is active when data changes, including updates
  // arriving from cloud sync on another device.
  store.onChange(() => { checkDue(); renderView(activeView()); });

  // Deep links (e.g. from Raycast): …/#desk, #log, #goals … (#campaign is the
  // old name for Goals).
  const openHash = () => {
    let v = location.hash.slice(1);
    if (v === 'campaign') v = 'goals';
    if (SCREEN_TITLES[v]) showView(v);
  };
  window.addEventListener('hashchange', openHash);
  openHash();

  registerSW();
}
boot();

// ---- service worker + in-app update banner ----
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  let updateAccepted = false;
  let reloading = false;

  // When the freshly-activated SW takes control (only after the user taps
  // Refresh), reload once to run the new code.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updateAccepted || reloading) return;
    reloading = true;
    window.location.reload();
  });

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('sw.js');
      // A new version may already be waiting from a previous visit.
      if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          // "installed" + an existing controller == this is an update, not first install.
          if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(reg);
        });
      });
      // Proactively check for a new deploy each time the app is reopened/refocused.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    } catch { /* offline / unsupported — app still works from cache */ }

    function showUpdateBanner(reg) {
      const banner = $('#update-banner');
      if (!banner || banner.dataset.shown === '1') return;
      banner.dataset.shown = '1';
      banner.classList.remove('hidden');
      $('#update-apply').onclick = () => {
        updateAccepted = true;
        banner.classList.add('hidden');
        if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        else window.location.reload();
      };
      $('#update-dismiss').onclick = () => { banner.classList.add('hidden'); };
    }
  });
}
