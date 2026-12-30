// charts.js — tiny dependency-free SVG charts, drawn into a container element.
// Colors are CSS values (usually variables), set as styles so they follow the
// light and dark themes.

const NS = 'http://www.w3.org/2000/svg';
const money = (n) => '$' + (Math.round(n * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });

function el(tag, attrs = {}, kids = []) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const k of kids) e.appendChild(k);
  return e;
}

function emptyState(container, msg) {
  container.innerHTML = `<div class="chart-empty">${msg}</div>`;
}

// ---- Bar chart (single or stacked series) ----
// data: [{ label, values: {seriesKey: number} }], series: [{key,label,color}]
export function barChart(container, data, series, opts = {}) {
  container.innerHTML = '';
  if (!data.length) return emptyState(container, opts.empty || 'No data yet');

  const W = opts.width || container.clientWidth || 320;
  const H = opts.height || (W > 640 ? 230 : 190);
  const padL = 52, padR = 4, padT = 16, padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // `grouped`: series sit side by side in each slot instead of stacking.
  const totals = data.map((d) => (opts.grouped
    ? Math.max(0, ...series.map((s) => d.values[s.key] || 0))
    : series.reduce((a, s) => a + (d.values[s.key] || 0), 0)));
  const refV = opts.refLine ? opts.refLine.value : 0;
  const max = Math.max(1, refV, ...totals);
  const niceMax = niceCeil(max);

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': describe(data, series) });

  // gridlines + y labels
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const y = padT + plotH - (plotH * i) / ticks;
    const val = (niceMax * i) / ticks;
    svg.appendChild(el('line', { x1: padL, y1: y, x2: W - padR, y2: y, class: 'grid' }));
    svg.appendChild(text(padL - 8, y + 4, money(val), 'axis end'));
  }

  const groupW = plotW / data.length;
  const every = labelEvery(data, plotW);
  const barW = Math.min(38, groupW * 0.62);

  data.forEach((d, i) => {
    const cx = padL + groupW * i + groupW / 2;
    let yCursor = padT + plotH;
    const subW = opts.grouped ? (barW - 3 * (series.length - 1)) / series.length : barW;
    series.forEach((s, si) => {
      const v = d.values[s.key] || 0;
      if (v <= 0) return;
      const h = (v / niceMax) * plotH;
      if (opts.grouped) yCursor = padT + plotH;
      yCursor -= h;
      const bx = opts.grouped ? cx - barW / 2 + si * (subW + 3) : cx - barW / 2;
      // Color: per-point+series override, per-point override, then series.
      const fill = (d.colors && d.colors[s.key]) || d.color || s.color;
      // `planned` series draw as a translucent bar with a dashed outline so a
      // forecast never reads as money already earned.
      const rect = el('rect', {
        x: bx, y: yCursor, width: subW, height: Math.max(0, h),
        class: s.planned ? 'bar planned' : 'bar',
        style: s.planned ? `fill:${fill};stroke:${fill}` : `fill:${fill}`,
      });
      rect.appendChild(el('title', {}, [document.createTextNode(`${d.title || d.label}, ${s.label}: ${money(v)}`)]));
      svg.appendChild(rect);
    });
    if (i % every === 0) {
      svg.appendChild(text(cx, H - 10, d.label, `axis mid${d.strong ? ' strong' : ''}`));
    }
  });

  // optional reference line (a goal)
  if (opts.refLine) {
    const ry = padT + plotH - (Math.min(opts.refLine.value, niceMax) / niceMax) * plotH;
    svg.appendChild(el('line', { x1: padL, y1: ry, x2: W - padR, y2: ry, class: 'refline' }));
    if (opts.refLine.label) svg.appendChild(text(W - padR, ry - 5, opts.refLine.label, 'axis end strong'));
  }

  container.appendChild(svg);
}

// ---- Line chart (multiple series) ----
// data: [{label, values:{key:number}}], series:[{key,label,color}]
export function lineChart(container, data, series, opts = {}) {
  container.innerHTML = '';
  if (!data.length) return emptyState(container, opts.empty || 'No data yet');

  const W = opts.width || container.clientWidth || 320;
  const H = opts.height || (W > 640 ? 230 : 190);
  const padL = 52, padR = 16, padT = 16, padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  let max = 0;
  for (const d of data) for (const s of series) max = Math.max(max, d.values[s.key] || 0);
  const niceMax = niceCeil(Math.max(1, max));

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': describe(data, series) });

  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const y = padT + plotH - (plotH * i) / ticks;
    const val = (niceMax * i) / ticks;
    svg.appendChild(el('line', { x1: padL, y1: y, x2: W - padR, y2: y, class: 'grid' }));
    svg.appendChild(text(padL - 8, y + 4, money(val), 'axis end'));
  }

  const every = labelEvery(data, plotW);
  const xFor = (i) => data.length === 1 ? padL + plotW / 2 : padL + (plotW * i) / (data.length - 1);
  const yFor = (v) => padT + plotH - (v / niceMax) * plotH;

  series.forEach((s) => {
    const pts = data.map((d, i) => `${xFor(i)},${yFor(d.values[s.key] || 0)}`);
    svg.appendChild(el('polyline', { points: pts.join(' '), class: 'line', style: `stroke:${s.color}` }));
    data.forEach((d, i) => {
      const c = el('circle', { cx: xFor(i), cy: yFor(d.values[s.key] || 0), r: 3.5, class: 'dot', style: `fill:${s.color}` });
      c.appendChild(el('title', {}, [document.createTextNode(`${d.title || d.label}, ${s.label}: $${(d.values[s.key] || 0).toFixed(2)}`)]));
      svg.appendChild(c);
    });
  });

  data.forEach((d, i) => {
    if (i % every === 0) {
      svg.appendChild(text(xFor(i), H - 10, d.label, 'axis mid'));
    }
  });

  container.appendChild(svg);
}

// Label every n-th point, so labels never run into each other.
const labelEvery = (data, w) => Math.max(1, Math.ceil((data.length * (Math.max(...data.map((d) => d.label.length)) * 7 + 8)) / w));

function text(x, y, str, cls) {
  const t = el('text', { x, y, class: cls || '' });
  t.textContent = str;
  return t;
}

// What a screen reader hears for a chart: each point's total.
function describe(data, series) {
  return data.map((d) => `${d.title || d.label}: ${series.map((s) => `${s.label} ${money(d.values[s.key] || 0)}`).join(', ')}`).join('; ');
}

function niceCeil(n) {
  if (n <= 0) return 100; // nothing yet: a plain $0 to $100 scale
  const mag = Math.pow(10, Math.floor(Math.log10(n)));
  const norm = n / mag;
  return ([1, 1.2, 1.6, 2, 3, 4, 5, 6, 8].find((x) => norm <= x) || 10) * mag;
}

export function legend(container, series) {
  container.innerHTML = series.map((s) =>
    `<span class="legend-item"><i class="legend-dot${s.planned ? ' planned' : ''}" style="--c:${s.color}"></i>${s.label}</span>`
  ).join('');
}
