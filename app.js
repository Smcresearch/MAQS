/* MAQS — All Indices, Equity + Gold + Silver */

const M = MULTIASSET_DATA;

/* MAQS is ONE strategy, not a comparison tool: the All Indices universe run
   with the full Equity + Gold + Silver sleeve. data.js still carries the other
   universes and sleeves because the same pipeline builds them, but nothing here
   selects between them — there is no universe switch and no sleeve switch.

   UNIVERSE and SLEEVE are therefore the only run this file ever reads, and
   VKEYS is the single-entry list every chart maps over. Widening the terminal
   again is a matter of putting keys back into VKEYS, not of rewriting the
   renderers. */
const UNIVERSE = 'T759';
const SLEEVE = 'goldsilver';
const VARIANTS = {
  goldsilver: { label: 'Equity + Gold + Silver', short: 'MAQS', color: '#22d3ee' }
};
const VKEYS = [SLEEVE];
const BENCH_COLOR = '#8b5cf6';
const UNIV_LABEL = { T759: 'All Indices' };

let state = {
  universe: UNIVERSE,
  variant: SLEEVE,
  tab: 'overview',
  // Long-term holding threshold in days, used by the Churning tab. 365 is the
  // Indian listed-equity rule; the tab lets it be changed.
  ltDays: 365,
  chartTypes: {
    equityOverview: 'line', equityMain: 'line', bullionChart: 'bar',
    churnHeldChart: 'line', churnFlowChart: 'bar'
  }
};
const charts = {};

/* ── SIZING MODE ─────────────────────────────────
   'model' shows the engine's own book, sized against Rs.1 crore, where rounding
   a position to whole shares is immaterial.

   'amount' adjusts that same history for a real rupee figure. Each month the
   published book is re-sized into whole shares with a one-share floor, and the
   ONLY thing carried across is what that rounding did to the month:

       adjustment = return at achieved weights - return at target weights
       month      = the model's own month + adjustment

   Anchoring to the model this way is deliberate. Rebuilding the return from the
   holdings alone would also swap out the engine's accounting — it carries
   positions at average cost and books their P&L on rebalance, which a fresh
   buyer of the published book does not — and that is worth about 4pp of CAGR
   over this window. That difference is a property of the method, not of the
   amount, so it is held constant: at a large amount the adjustment vanishes and
   the numbers converge on the published ones, which is the behaviour you want.

   Capital compounds, so the lumpiness eases as the book grows. */
let sizing = { mode: 'model', amount: 100000 };
const _seriesCache = {};

function haveBooks(u, v) {
  return typeof MONTHLY_HOLDINGS !== 'undefined' && !!MONTHLY_HOLDINGS[`${u}_${v}`];
}

/* The book's return at its target weights — the no-rounding reference. */
function exactReturn(holds) {
  const priced = holds.filter(h => h.p != null && h.r != null && h.w != null);
  const wsum = priced.reduce((a, h) => a + h.w, 0);
  if (!wsum) return null;
  return priced.reduce((a, h) => a + (h.w / wsum) * (h.r / 100), 0);
}

function amountSeries(u, v) {
  const ck = `${u}_${v}_${sizing.amount}`;
  if (_seriesCache[ck]) return _seriesCache[ck];

  const books = MONTHLY_HOLDINGS[`${u}_${v}`] || {};
  const model = mon(u, v);
  const out = { rets: [], adj: [], overshoot: 0, minAmount: 0 };
  let wealth = sizing.amount;
  model.forEach(row => {
    const holds = books[row.trade_month] || [];
    const s = sizeBook(holds, wealth);
    const exact = exactReturn(holds);
    const adj = (s.ret == null || exact == null) ? 0 : s.ret / 100 - exact;
    const r = row.port_ret + adj;
    out.rets.push(r);
    out.adj.push(adj);
    if (s.invested > wealth) out.overshoot = Math.max(out.overshoot, s.invested / wealth - 1);
    out.minAmount = Math.max(out.minAmount, s.invested);
    wealth *= (1 + r);
  });
  out.final = wealth;
  _seriesCache[ck] = out;
  return out;
}

/* Every headline statistic, recomputed from a monthly return series — the same
   definitions the Python extractor uses, so model and amount modes are directly
   comparable. */
function computeMetrics(port, bench, rf) {
  const n = port.length, yrs = n / 12;
  const sum = a => a.reduce((x, y) => x + y, 0);
  const mean = a => a.length ? sum(a) / a.length : 0;
  const sd = a => {
    if (a.length < 2) return 0;
    const m = mean(a);
    return Math.sqrt(sum(a.map(x => (x - m) ** 2)) / (a.length - 1));
  };
  const S12 = Math.sqrt(12);
  // The risk-free rate moves month to month; a single average would shift Sharpe
  // and Sortino by a couple of basis points against the published figures.
  const rfArr = Array.isArray(rf) ? rf : port.map(() => rf);

  const growth = port.reduce((a, r) => a * (1 + r), 1);
  const bgrowth = bench.reduce((a, r) => a * (1 + r), 1);
  const cagr = growth ** (1 / yrs) - 1;
  const bcagr = bgrowth ** (1 / yrs) - 1;

  const excess = port.map((r, i) => r - rfArr[i] / 12);
  const negDev = Math.sqrt(mean(excess.map(x => Math.min(x, 0) ** 2))) * S12;

  let eq = 1, peak = 0, mdd = 0, under = 0, longest = 0;
  port.forEach(r => {
    eq *= (1 + r); peak = Math.max(peak, eq);
    const dd = eq / peak - 1;
    mdd = Math.min(mdd, dd);
    under = dd < -1e-9 ? under + 1 : 0;
    longest = Math.max(longest, under);
  });
  let beq = 1, bpeak = 0, bmdd = 0;
  bench.forEach(r => { beq *= (1 + r); bpeak = Math.max(bpeak, beq); bmdd = Math.min(bmdd, beq / bpeak - 1); });

  const wins = port.filter(r => r > 0), losses = port.filter(r => r <= 0);
  const downside = port.filter(r => r < 0);      // strictly negative, unlike `losses`
  const mp = mean(port), mb = mean(bench);
  const cov = sum(port.map((r, i) => (r - mp) * (bench[i] - mb))) / (n - 1);
  const bvar = sd(bench) ** 2;
  const active = port.map((r, i) => r - bench[i]);
  const te = sd(active) * S12;
  const srt = [...port].sort((a, b) => a - b);
  // Linear-interpolated percentile, matching numpy's default.
  const q = p => {
    const pos = p / 100 * (srt.length - 1);
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return srt[lo] + (pos - lo) * (srt[hi] - srt[lo]);
  };
  const var95 = q(5), var99 = q(1);
  const tail = t => { const s = srt.filter(x => x <= t); return s.length ? mean(s) : t; };

  return {
    months: n, years: yrs, growth_of_1: growth, total_return: growth - 1,
    cagr, bench_cagr: bcagr, alpha_ann: cagr - bcagr, bench_total_return: bgrowth - 1,
    vol: sd(port) * S12, bench_vol: sd(bench) * S12,
    downside_dev: downside.length > 1 ? sd(downside) * S12 : NaN,
    sharpe: sd(excess) > 0 ? mean(excess) / sd(excess) * S12 : NaN,
    sortino: negDev > 0 ? mean(excess) * 12 / negDev : NaN,
    max_dd: mdd, bench_max_dd: bmdd, dd_duration: longest,
    calmar: mdd ? cagr / Math.abs(mdd) : NaN,
    win_rate: wins.length / n,
    profit_factor: losses.length && sum(losses) !== 0 ? sum(wins) / Math.abs(sum(losses)) : Infinity,
    best_month: Math.max(...port), worst_month: Math.min(...port),
    avg_gain: wins.length ? mean(wins) : 0, avg_loss: losses.length ? mean(losses) : 0,
    expectancy: mp,
    beta: bvar ? cov / bvar : NaN,
    corr_bench: (sd(port) * sd(bench)) ? cov / (sd(port) * sd(bench)) : NaN,
    tracking_error: te, info_ratio: te > 0 ? mean(active) * 12 / te : NaN,
    var95, var99, cvar95: tail(var95), cvar99: tail(var99),
    rf_avg: mean(rfArr)
  };
}

const _metricCache = {};
function amountMetrics(u, v) {
  const ck = `${u}_${v}_${sizing.amount}`;
  if (_metricCache[ck]) return _metricCache[ck];
  const model = M.runs[`${u}_${v}`];
  const s = amountSeries(u, v);
  const m = computeMetrics(s.rets, benchRets(u), mon(u, SLEEVE).map(r => r.rf));
  // Carry over what does not depend on sizing: labels, sleeve weights, and the
  // engine's ex-ante forecasts (made at formation, before any rupee figure).
  _metricCache[ck] = {
    ...model, ...m,
    bench_name: model.bench_name, variant_name: model.variant_name,
    universe_name: model.universe_name,
    stock_w: model.stock_w, gold_w: model.gold_w, silver_w: model.silver_w,
    final_value: s.final, overshoot: s.overshoot, min_amount: s.minAmount,
    sized: true
  };
  return _metricCache[ck];
}

/* ── DATA ACCESSORS ──────────────────────────── */
function sized(u = state.universe, v = state.variant) {
  return sizing.mode === 'amount' && haveBooks(u, v);
}
function run(u = state.universe, v = state.variant) {
  return sized(u, v) ? amountMetrics(u, v) : M.runs[`${u}_${v}`];
}
function mon(u = state.universe, v = state.variant) { return M.monthly[`${u}_${v}`]; }
/* The month list, benchmark and risk-free series are properties of the universe,
   not of the sleeve — every sleeve of a universe carries the identical values —
   so these read the one run the terminal displays rather than the retired
   'base' run, which is no longer surfaced anywhere. */
function months(u = state.universe) { return mon(u, SLEEVE).map(r => r.trade_month); }
function benchRets(u = state.universe) { return mon(u, SLEEVE).map(r => r.bench_ret); }

/* NSE Multi Asset benchmarks (data.js `ma_bench`, from update_ma_bench.py), shown
   BESIDE the Nifty 500 — which stays the benchmark behind alpha, beta and "Beat".
   A benchmark missing any of the window's months is left out entirely rather
   than drawn with a silent gap. */
const MA_COLORS = { MA1: '#a78bfa', MA2: '#f472b6', BSE500: '#34d399' };
function maList(u = state.universe) {
  if (!M.ma_bench) return [];
  return Object.keys(M.ma_bench).filter(k => months(u).every(m => M.ma_bench[k].rets[m] != null));
}
const maName = k => M.ma_bench[k].name;
function maRets(k, u = state.universe) { return months(u).map(m => M.ma_bench[k].rets[m]); }
/* Month-to-date of the unfinished month, only when it is the same month MAQS shows live. */
function maLive(k) {
  const l = M.ma_bench?.[k]?.live;
  return l && M.live && l.month === M.live.month ? l.ret : null;
}
const maLines = fn => maList().map(k => ({
  label: maName(k), data: fn(maRets(k)), borderColor: MA_COLORS[k],
  borderDash: [2, 3], borderWidth: 1.5, pointRadius: 0, tension: 0.25, fill: false
}));
/* Metrics of the strategy measured against one Multi Asset index (model book). */
function maMetrics(k, u = state.universe, v = state.variant) {
  return computeMetrics(mon(u, v).map(r => r.port_ret), maRets(k, u), mon(u, SLEEVE).map(r => r.rf));
}
function portRets(u = state.universe, v = state.variant) {
  return sized(u, v) ? amountSeries(u, v).rets : mon(u, v).map(r => r.port_ret);
}

/* Month counts, off whichever series is in force, so they follow the sizing mode. */
function monthTally(u = state.universe, v = state.variant) {
  const p = portRets(u, v), b = benchRets(u);
  let positive = 0, beat = 0;
  p.forEach((r, i) => {
    if (r > 0) positive++;
    if (r > b[i]) beat++;
  });
  return { positive, beat, total: p.length };
}
/* The current book, with sectors re-derived from SECTOR_MAP (built from the price
   files' own Industry column). The constituent lists only cover the Nifty 500, so
   without this most of the All-Indices book reads "Other / Unclassified". */
const _bookCache = {};
function book() {
  const u = state.universe;
  if (_bookCache[u]) return _bookCache[u];
  const src = M.holdings[u];
  if (typeof SECTOR_MAP === 'undefined') return src;

  const holdings = src.holdings.map(h => ({ ...h, sector: SECTOR_MAP[h.symbol] || h.sector }));
  const agg = {};
  holdings.forEach(h => { agg[h.sector] = (agg[h.sector] || 0) + h.weight; });
  _bookCache[u] = {
    ...src,
    holdings,
    sectors: Object.entries(agg).sort((a, b) => b[1] - a[1]),
    unclassified: holdings.filter(h => h.sector === 'Other / Unclassified').length
  };
  return _bookCache[u];
}

/* ── MATH ────────────────────────────────────── */
function growth(rets, start = 1) {
  let v = start;
  return rets.map(r => (v *= (1 + r)));
}
function underwater(rets) {
  let peak = 0;
  return growth(rets).map(v => { peak = Math.max(peak, v); return (v / peak - 1) * 100; });
}
function rolling(rets, w = 12) {
  return rets.map((_, i) => {
    if (i < w - 1) return null;
    let p = 1;
    for (let j = i - w + 1; j <= i; j++) p *= (1 + rets[j]);
    return (p - 1) * 100;
  });
}

/* ── FORMAT ──────────────────────────────────── */
const pct = (v, d = 2) => v == null || isNaN(v) ? '—' : (v * 100).toFixed(d) + '%';
const spct = (v, d = 2) => v == null || isNaN(v) ? '—' : (v >= 0 ? '+' : '') + (v * 100).toFixed(d) + '%';
const num = (v, d = 2) => v == null || isNaN(v) ? '—' : Number(v).toFixed(d);
const snum = (v, d = 2) => v == null || isNaN(v) ? '—' : (v >= 0 ? '+' : '') + Number(v).toFixed(d);
const tone = v => v > 0 ? 'text-emerald' : (v < 0 ? 'text-rose' : '');
const money = v => '₹' + Math.round(v).toLocaleString('en-IN');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtMonth = m => MON[+String(m).slice(5, 7) - 1] + ' ' + String(m).slice(0, 4);

/* Market cap + NSE size tier under a stock's name (mcap.js, Host_portfolio/scratch/maqs_mcap.py).
   Today's market cap, not the cap in the month shown. Bullion ETFs and unknown names get nothing. */
const TIER_COLOR = { Large: '#60a5fa', Mid: '#a78bfa', Small: '#fbbf24', Micro: '#f87171' };
function capTag(sym) {
  const c = typeof MCAP !== 'undefined' && MCAP[sym];
  if (!c) return '';
  const t = c.t ? `<span style="color:${TIER_COLOR[c.t]}">${c.t}</span>` : 'No tier';
  const cr = c.cr != null ? ` · ₹${c.cr.toLocaleString('en-IN')} Cr` : '';
  return `<div style="font-size:.62rem;font-weight:500;opacity:.85;white-space:nowrap" title="Market cap at ${MCAP_AS_OF} prices; tier = NSE index list">${t}${cr}</div>`;
}

/* ── GLOBAL CONTROLS ─────────────────────────── */
/* switchUniverse / switchVariant are gone: MAQS is a single strategy, so the
   universe and sleeve are fixed at UNIVERSE / SLEEVE and there is nothing to
   switch between. Portfolio Size is the only control left that restates the
   numbers. */

function setSizingMode(mode) {
  sizing.mode = mode;
  sharedInvest = sizing.amount;
  renderSizingBar();
  renderHeader();
  renderTab(state.tab);
}

let _amtTimer = null;
function setAmount(v) {
  const n = Math.max(1000, +v || 0);
  sizing.amount = n;
  sharedInvest = n;
  // Typing a figure is a statement of intent — switch into amount mode for it.
  sizing.mode = 'amount';
  clearTimeout(_amtTimer);
  _amtTimer = setTimeout(() => {
    renderSizingBar();
    renderHeader();
    renderTab(state.tab);
  }, 250);
}

window.setSizingMode = setSizingMode;
window.setAmount = setAmount;

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + tab));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  renderTab(tab);
}

function switchChartType(id, type) {
  state.chartTypes[id] = type;
  renderTab(state.tab);
}

function toggleTheme() {
  const target = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', target);
  localStorage.setItem('som-theme', target);
  Chart.defaults.color = target === 'light' ? '#475569' : '#94a3b8';
  renderTab(state.tab);
}

function closeModal() { document.getElementById('hmModal').classList.remove('open'); }

/* Download the full monthly series — the strategy plus
   the benchmark — so anything on screen can be checked in a spreadsheet. */
function exportReport() {
  const u = state.universe, ms = months(u), b = benchRets(u);
  const mas = maList(u);
  const head = ['Month', ...VKEYS.map(v => VARIANTS[v].label), M.runs[`${u}_base`].bench_name,
                ...mas.map(maName), 'Status'];
  const rows = ms.map((m, i) =>
    [m, ...VKEYS.map(v => (portRets(u, v)[i] * 100).toFixed(4)), (b[i] * 100).toFixed(4),
     ...mas.map(k => (M.ma_bench[k].rets[m] * 100).toFixed(4)), 'complete']);
  if (M.live) {
    const lb = M.live.runs[`${u}_base`].bench_ret;
    rows.push([M.live.month,
      ...VKEYS.map(v => (M.live.runs[`${u}_${v}`].port_ret * 100).toFixed(4)),
      (lb * 100).toFixed(4), ...mas.map(() => ''),
      `live month-to-date as of ${M.live.as_of} — excluded from all statistics`]);
  }
  const csv = [head, ...rows].map(r => r.join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `MAQS_monthly_returns.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

window.switchTab = switchTab;
window.switchChartType = switchChartType;
window.toggleTheme = toggleTheme;
window.closeModal = closeModal;
window.exportReport = exportReport;

/* ── CHART HELPER ────────────────────────────── */
function mkChart(id, defaultType, data, options) {
  const el = document.getElementById(id);
  if (!el) return;
  if (charts[id]) charts[id].destroy();

  const type = state.chartTypes[id] || defaultType;
  if (type === 'dot') {
    data.datasets.forEach(ds => { ds.showLine = false; ds.pointRadius = 4; });
  } else if (type === 'line') {
    data.datasets.forEach(ds => {
      if (ds.showLine === undefined) ds.showLine = true;
      if (ds.pointRadius === undefined) ds.pointRadius = id.includes('equity') ? 0 : 2;
    });
  }

  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  const gridCol = isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.04)';
  const tickCol = isLight ? '#475569' : '#64748b';
  const labelCol = isLight ? '#1e293b' : '#94a3b8';

  const defaults = {
    responsive: true, maintainAspectRatio: false,
    interaction: { intersect: false, mode: 'index' },
    plugins: {
      legend: { labels: { color: labelCol, boxWidth: 10, font: { size: 10 } } },
      tooltip: {
        backgroundColor: isLight ? 'rgba(255,255,255,0.95)' : 'rgba(10,22,42,0.95)',
        titleColor: isLight ? '#06b6d4' : '#22d3ee',
        bodyColor: isLight ? '#1e293b' : '#e2e8f0',
        borderColor: isLight ? 'rgba(0,0,0,0.1)' : 'rgba(34,211,238,0.2)',
        borderWidth: 1, padding: 12, cornerRadius: 8, displayColors: true,
        bodyFont: { family: "'Roboto Mono', monospace", size: 12 },
        titleFont: { family: "'Inter', sans-serif", weight: 'bold', size: 14 }
      }
    },
    scales: {
      x: { grid: { color: gridCol }, ticks: { color: tickCol, maxTicksLimit: 12 } },
      y: { grid: { color: gridCol }, ticks: { color: tickCol } }
    }
  };

  const verticalLinePlugin = {
    id: 'verticalLine',
    afterDraw: (chart) => {
      if (chart.tooltip?._active?.length) {
        const x = chart.tooltip._active[0].element.x;
        const yAxis = chart.scales.y, ctx = chart.ctx;
        ctx.save(); ctx.beginPath();
        ctx.moveTo(x, yAxis.top); ctx.lineTo(x, yAxis.bottom);
        ctx.lineWidth = 1;
        ctx.strokeStyle = isLight ? 'rgba(0,0,0,0.2)' : 'rgba(34,211,238,0.3)';
        ctx.setLineDash([5, 5]); ctx.stroke(); ctx.restore();
      }
    }
  };

  charts[id] = new Chart(el.getContext('2d'), {
    type: type === 'dot' ? 'line' : type,
    data,
    options: Object.assign({}, defaults, options),
    plugins: [verticalLinePlugin]
  });

  renderChartControls(id);
}

function renderChartControls(id) {
  const container = document.querySelector(`.chart-controls[data-for="${id}"]`);
  if (!container) return;
  const current = state.chartTypes[id] || 'line';
  const types = [{ id: 'line', icon: '📈' }, { id: 'bar', icon: '📊' }, { id: 'dot', icon: '●' }];
  container.innerHTML = types.map(t =>
    `<button class="chart-control-btn ${current === t.id ? 'active' : ''}"
       onclick="switchChartType('${id}','${t.id}')">${t.icon}</button>`).join('');
}

/* ── HEADER / SLEEVE SELECTOR ────────────────── */
/* The in-progress month, if the data has one. Its return is month-to-date, so it
   is deliberately kept out of every statistic and shown on its own. */
function liveRow(u = state.universe, v = state.variant) {
  if (!M.live) return null;
  const model = M.live.runs[`${u}_${v}`];
  if (!model || !sized(u, v)) return model;
  // Same adjustment as the history: size the live book against what the amount
  // has compounded to, and carry across only what the rounding changed.
  const books = MONTHLY_HOLDINGS[`${u}_${v}`] || {};
  const holds = books[M.live.month] || [];
  const s = sizeBook(holds, amountSeries(u, v).final);
  const exact = exactReturn(holds);
  if (s.ret == null || exact == null) return model;
  return { ...model, port_ret: model.port_ret + (s.ret / 100 - exact) };
}

function renderHeader() {
  const w = M.meta.window, r = run();
  document.getElementById('last-refresh').textContent = 'Terminal Updated: ' + M.meta.generated;
  const liveNote = M.live
    ? ` · ${fmtMonth(M.live.month)} is live (month-to-date to ${M.live.as_of}) and is excluded from every statistic`
    : '';
  const sizeNote = sizing.mode === 'amount'
    ? ` · sized for ${money(sizing.amount)}, whole shares`
    : ' · model book, ₹1 Cr';
  // The silver sleeve cannot be funded before SILVERBEES lists (2022-05-10), so
  // a window that opens earlier runs without it for its first months and says so
  // here, rather than leaving a reader to assume all three assets were held
  // throughout. Nothing is back-filled for those months.
  const sw = w.silver_from;
  const holdsSilver = state.variant === 'silver' || state.variant === 'goldsilver';
  const noSilver = (holdsSilver && sw && sw > w.first)
    ? ` · SILVERBEES lists 2022-05-10, so the first ${w.months_without_silver} months run `
      + `${state.variant === 'goldsilver' ? '10% gold / 90% equity' : '100% equity'}`
      + ` and the silver sleeve starts ${fmtMonth(sw)}`
    : '';
  document.getElementById('backtest-period').textContent =
    `Backtest: ${fmtMonth(w.first)} – ${fmtMonth(w.last)} · ${w.months} completed months${noSilver} · all metrics computed over this period${sizeNote}${liveNote}`;

  /* The header regime badge ("Bullion: return up, drawdown down") was removed:
     it editorialised the sleeve comparison in the masthead, where the same
     figures are already reported plainly in the metric tiles below. */

  // The sleeve is fixed, so its composition is stated rather than selected.
  const sub = document.getElementById('sleeve-sub');
  if (sub) {
    sub.textContent = `${UNIV_LABEL[state.universe]} · ${pct(r.stock_w, 0)} stocks · `
      + `${pct(r.gold_w, 0)} GOLDBEES · ${pct(r.silver_w, 0)} SILVERBEES — fixed weights of total `
      + 'capital, rebalanced monthly with the equity basket.'
      + (noSilver ? ` Until ${fmtMonth(sw)} the silver weight goes to stocks, since SILVERBEES did not yet trade.` : '');
  }
}

function renderSizingBar() {
  const tabs = document.getElementById('sizing-tabs');
  if (tabs) {
    tabs.innerHTML = [['model', 'Model ₹1 Cr'], ['amount', 'Your Amount']].map(([m, label]) =>
      `<button class="layer-tab-btn ${sizing.mode === m ? 'active' : ''}"
         onclick="setSizingMode('${m}')">${label}</button>`).join('');
  }
  const sub = document.getElementById('sizing-sub');
  if (!sub) return;
  if (sizing.mode === 'model') {
    sub.textContent = 'Showing the engine\'s own book, sized against ₹1 crore — share rounding is immaterial at that size. '
      + 'Switch to Your Amount to re-derive every statistic from what your money could actually buy.';
  } else {
    const r = run();
    const over = r.overshoot ? ` Largest month needed ${pct(r.overshoot, 1)} more than the capital on hand at the time.` : '';
    sub.textContent = `Every statistic below is restated for ${money(sizing.amount)}: each month's book re-sized into whole `
      + `shares (minimum 1 of each), and only what that rounding changed is carried onto the published month. `
      + `Capital compounds, so the effect fades as the book grows — at a large enough amount the numbers converge on the model's.${over}`;
  }
}

/* ── TAB DISPATCH ────────────────────────────── */
function renderTab(tab) {
  if (tab === 'overview')  renderOverview();
  if (tab === 'heatmap')   renderHeatmapTab();
  if (tab === 'risk')      renderRisk();
  if (tab === 'metrics')   renderMetrics();
  if (tab === 'bullion')   renderBullion();
  if (tab === 'churning')  renderChurning();
  if (tab === 'portfolio') renderPortfolio();
  if (tab === 'liquid')    renderLiquid();
}

/* ══════════════════════════════════════════════
   OVERVIEW
══════════════════════════════════════════════ */
function renderOverview() {
  const r = run();

  const t = monthTally();
  const kpis = [
    { label: 'CAGR', value: pct(r.cagr, 2), color: 'var(--emerald)',
      sub: `${r.bench_name} ${pct(r.bench_cagr, 2)}` },
    { label: 'Alpha (ann.)', value: spct(r.alpha_ann, 2),
      color: r.alpha_ann >= 0 ? 'var(--emerald)' : 'var(--rose)', sub: `vs ${r.bench_name}` },
    // The engine's forecast at formation — made before any rupee figure, so it
    // does not move with the Portfolio Size setting.
    { label: 'Ex-Ante Sharpe', value: num(r.exante_sharpe_avg), color: 'var(--cyan)',
      sub: `latest ${num(r.exante_sharpe_current)} · realised ${num(r.sharpe)}` },
    { label: 'Max Drawdown', value: pct(r.max_dd, 2), color: 'var(--rose)',
      sub: `${r.dd_duration} mo underwater` },
    { label: 'Volatility', value: pct(r.vol, 2), color: 'var(--gold)', sub: `Beta ${num(r.beta)}` },
    { label: 'Positive Months', value: `${t.positive} / ${t.total}`, color: 'var(--emerald)',
      sub: `${pct(t.positive / t.total, 1)} of months in profit` },
    { label: `Beat ${r.bench_name}`, value: `${t.beat} / ${t.total}`,
      color: t.beat * 2 >= t.total ? 'var(--emerald)' : 'var(--rose)',
      sub: `${pct(t.beat / t.total, 1)} of months outperformed` }
  ];
  if (r.sized) {
    kpis.push({
      label: `${money(sizing.amount)} would be`, value: money(r.final_value),
      color: 'var(--cyan)', sub: `${spct(r.total_return, 1)} over ${r.months} months`
    });
    const model = M.runs[`${state.universe}_${state.variant}`];
    kpis.push({
      label: 'vs Model Book', value: spct(r.cagr - model.cagr, 2),
      color: r.cagr >= model.cagr ? 'var(--emerald)' : 'var(--rose)',
      sub: `model CAGR ${pct(model.cagr, 2)}`
    });
  }
  document.getElementById('kpi-row').innerHTML = kpis.map(k => `
    <div class="kpi-card" style="--accent:${k.color}">
      <span class="kpi-label">${k.label}</span>
      <span class="kpi-value" style="color:${k.color}">${k.value}</span>
      <span class="kpi-delta">${k.sub}</span>
    </div>`).join('');

  const ms = months().map(fmtMonth);
  mkChart('equityOverview', 'line', {
    labels: ms,
    datasets: [
      ...VKEYS.map(v => ({
        label: VARIANTS[v].label,
        data: growth(portRets(state.universe, v)),
        borderColor: VARIANTS[v].color,
        backgroundColor: VARIANTS[v].color + '22',
        borderWidth: v === state.variant ? 3 : 1.5,
        tension: 0.25, fill: false
      })),
      {
        label: r.bench_name, data: growth(benchRets()),
        borderColor: BENCH_COLOR, borderDash: [6, 4], borderWidth: 1.5, tension: 0.25, fill: false
      },
      ...maLines(growth)
    ]
  }, {
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ₹${c.parsed.y.toFixed(2)}` } } },
    scales: { y: { ticks: { callback: v => '₹' + v.toFixed(1) } } }
  });

  renderLiveStrip();
  renderPeriods();
  renderRolling();
  renderCapture();
  renderSectorPie('overviewSectorPie');

  const pts = VKEYS.map(v => ({
    label: VARIANTS[v].label, color: VARIANTS[v].color,
    x: M.runs[`${state.universe}_${v}`].vol * 100,
    y: M.runs[`${state.universe}_${v}`].cagr * 100
  }));
  pts.push({ label: r.bench_name, color: BENCH_COLOR, x: r.bench_vol * 100, y: r.bench_cagr * 100 });
  maList().forEach(k => {
    const m = maMetrics(k);
    pts.push({ label: maName(k), color: MA_COLORS[k], x: m.bench_vol * 100, y: m.bench_cagr * 100 });
  });
  pts.push({ label: 'GOLDBEES', color: '#f4b942', x: M.bullion_bh.GOLDBEES.vol * 100, y: M.bullion_bh.GOLDBEES.cagr * 100 });
  pts.push({ label: 'SILVERBEES', color: '#9fb3c8', x: M.bullion_bh.SILVERBEES.vol * 100, y: M.bullion_bh.SILVERBEES.cagr * 100 });

  mkChart('scatterChart', 'scatter', {
    datasets: pts.map(p => ({
      label: p.label, data: [{ x: p.x, y: p.y }],
      backgroundColor: p.color, borderColor: p.color, pointRadius: 7, pointHoverRadius: 10
    }))
  }, {
    interaction: { mode: 'nearest', intersect: true },
    plugins: {
      tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.parsed.y.toFixed(1)}% CAGR at ${c.parsed.x.toFixed(1)}% vol` } }
    },
    scales: {
      x: { title: { display: true, text: 'Annualised volatility %' }, ticks: { callback: v => v + '%' } },
      y: { title: { display: true, text: 'CAGR %' }, ticks: { callback: v => v + '%' } }
    }
  });
}

/* The current, unfinished month: month-to-date against the
   benchmark and the two ETFs. Never folded into CAGR, Sharpe or drawdown. */
function renderLiveStrip() {
  const card = document.getElementById('live-card');
  if (!M.live) { card.style.display = 'none'; return; }
  card.style.display = '';

  const lr = liveRow();
  document.getElementById('live-title').textContent =
    `Live Month — ${fmtMonth(M.live.month)}`;
  document.getElementById('live-sub').textContent =
    `Book formed on the ${fmtMonth(M.meta.window.last)} close and held through ${fmtMonth(M.live.month)}. ` +
    `Month-to-date as of ${M.live.as_of} — the month has not finished, so these figures are excluded from every statistic on this site.`;

  const bench = lr ? lr.bench_ret : null;
  const rows = VKEYS.map(v => {
    const row = liveRow(state.universe, v);
    return {
      label: VARIANTS[v].label, color: VARIANTS[v].color,
      val: row ? row.port_ret : null,
      vs: row && bench != null ? row.port_ret - bench : null
    };
  });

  const assets = [
    { label: run().bench_name, color: BENCH_COLOR, val: bench, vs: null },
    { label: 'GOLDBEES', color: '#f4b942', val: M.live.gold, vs: null },
    { label: 'SILVERBEES', color: '#9fb3c8', val: M.live.silver, vs: null },
    ...maList().map(k => ({ label: maName(k), color: MA_COLORS[k], val: maLive(k), vs: null }))
  ];

  const line = r => `
    <tr${r.label === VARIANTS[state.variant].label ? ' style="background:rgba(34,211,238,.06)"' : ''}>
      <td><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${r.color};margin-right:.5rem"></span>${r.label}</td>
      <td class="mono ${tone(r.val)}" style="font-weight:600">${r.val == null ? '—' : spct(r.val)}</td>
      <td class="mono ${r.vs == null ? '' : tone(r.vs)}">${r.vs == null ? '' : spct(r.vs)}</td>
    </tr>`;

  document.getElementById('live-container').innerHTML = `
    <table class="data-table">
      <thead><tr><th>${fmtMonth(M.live.month)} month-to-date</th><th>Return</th><th>vs Benchmark</th></tr></thead>
      <tbody>
        ${rows.map(line).join('')}
        <tr><td colspan="3" style="height:.4rem;border:none"></td></tr>
        ${assets.map(line).join('')}
      </tbody>
    </table>`;
}

/* Trailing returns over the standard periods.
   Built from M.monthly[run], which holds only COMPLETED months -- the same rule
   the rest of the site follows, and the reason the in-progress month is carried
   separately as "Current" rather than folded into 3M / 6M / 1Y. Quarter- and
   year-to-date are likewise the completed months of the current quarter/year,
   so no figure in this table is ever a part-month. */
function compound(rows, field) {
  if (!rows || !rows.length) return null;
  let g = 1;
  for (const r of rows) {
    const v = r[field];
    if (v == null || isNaN(v)) return null;
    g *= (1 + v);
  }
  return g - 1;
}

function periodRows(runKey) {
  const all = (M.monthly && M.monthly[runKey]) || [];
  if (!all.length) return [];
  const last = all[all.length - 1].trade_month;           // e.g. '2026-08'
  const [ly, lm] = last.split('-').map(Number);
  const qStart = ly + '-' + String(Math.floor((lm - 1) / 3) * 3 + 1).padStart(2, '0');
  const tail = n => all.slice(-n);
  const since = pfx => all.filter(r => r.trade_month >= pfx);

  // [label, rows, months the period needs, always show the row]
  // 1Y / 2Y / 3Y are the standard trailing set and always hold a row, so a
  // universe without the history to fill one says so instead of quietly
  // omitting the period (HQ's fundamental screen starts 2023-06, so it has
  // fewer years behind it than the equity universes).
  const defs = [
    ['3 Months', tail(3), 3, false],
    ['6 Months', tail(6), 6, false],
    ['Quarter to date', since(qStart), null, false],
    ['Year to date', since(ly + '-01'), null, false],
    ['1 Year', tail(12), 12, true],
    ['2 Years', tail(24), 24, true],
    ['3 Years', tail(36), 36, true],
    ['Since inception', all, null, false]
  ];
  // A window longer than the available history would otherwise report a shorter
  // span as though it were the full period, so it is reported as unavailable
  // rather than mislabelled — never silently shortened.
  return defs
    .filter(([, rows, need, always]) => always || (rows.length && (need == null || all.length >= need)))
    .map(([label, rows, need]) => {
      const short = need != null && all.length < need;
      return {
        label, need, short,
        months: short ? all.length : rows.length,
        // Identical methodology at every horizon: the completed months of the
        // period, compounded. 2Y and 3Y are NOT a different calculation from
        // 1Y — only a longer slice of the same series.
        val: short ? null : compound(rows, 'port_ret'),
        bench: short ? null : compound(rows, 'bench_ret'),
        ma: Object.fromEntries(maList().map(k => [k, short ? null
          : rows.reduce((g, x) => g * (1 + M.ma_bench[k].rets[x.trade_month]), 1) - 1]))
      };
    });
}

/* Cumulative return over `months` restated per year. Multi-year rows report the
   cumulative figure (the house convention every other row uses) with this
   alongside it, so a 3Y number is never mistaken for an annual one. */
function annualise(v, months) {
  if (v == null || !months || months < 12) return null;
  return Math.pow(1 + v, 12 / months) - 1;
}

function renderPeriods() {
  const card = document.getElementById('periods-card');
  if (!card) return;
  const rows = periodRows(`${state.universe}_${state.variant}`);
  if (!rows.length) { card.style.display = 'none'; return; }
  card.style.display = '';

  const r = run();
  const lr = liveRow();
  document.getElementById('periods-title').textContent =
    `Trailing Returns — ${VARIANTS[state.variant].label}`;
  document.getElementById('periods-sub').textContent =
    `${r.universe_name} · compounded over completed months only, through ` +
    `${fmtMonth(M.meta.window.last)}. The in-progress month is shown separately ` +
    `as Current and is not part of any other row.`;

  const mas = maList();
  const line = (label, sub, val, bench, hl, ma = {}) => {
    const vs = (val != null && bench != null) ? val - bench : null;
    return `
    <tr${hl ? ' style="background:rgba(34,211,238,.06)"' : ''}>
      <td>${label}${sub ? ` <span class="text-muted" style="font-size:.7rem">${sub}</span>` : ''}</td>
      <td class="mono ${tone(val)}" style="font-weight:600">${val == null ? '—' : spct(val)}</td>
      <td class="mono ${tone(bench)}">${bench == null ? '—' : spct(bench)}</td>
      <td class="mono ${vs == null ? '' : tone(vs)}" style="font-weight:600">${vs == null ? '—' : spct(vs)}</td>
      ${mas.map(k => {
        const m = ma[k], d = (val != null && m != null) ? val - m : null;
        return `<td class="mono ${tone(m)}">${m == null ? '—' : spct(m)}</td>
      <td class="mono ${d == null ? '' : tone(d)}" style="font-weight:600">${d == null ? '—' : spct(d)}</td>`;
      }).join('')}
    </tr>`;
  };

  const current = lr
    ? line(`Current — ${fmtMonth(M.live.month)}`, 'month to date, not final',
           lr.port_ret, lr.bench_ret, true,
           Object.fromEntries(mas.map(k => [k, maLive(k)])))
    : '';

  // 'vs MA …' = MAQS return less that index's return over the same period.
  const maShort = k => maName(k).replace('NSE Multi Asset ', 'MA ');
  document.getElementById('periods-container').innerHTML = `
    <div style="overflow-x:auto"><table class="data-table">
      <thead><tr>
        <th>Period</th><th>Return</th><th>${r.bench_name}</th><th>vs Benchmark</th>
        ${mas.map(k => `<th style="color:${MA_COLORS[k]}">${maName(k)}</th>
        <th style="color:${MA_COLORS[k]}">vs ${maShort(k)}</th>`).join('')}
      </tr></thead>
      <tbody>
        ${current}
        ${current ? `<tr><td colspan="${4 + 2 * mas.length}" style="height:.4rem;border:none"></td></tr>` : ''}
        ${rows.map(x => line(x.label, periodNote(x), x.val, x.bench, false, x.ma)).join('')}
      </tbody>
    </table></div>`;
}

/* Rolling 1-year and 3-year returns, date-wise: windows ending on the last
   completed month-end and stepping back one year at a time (30 Nov 2026,
   30 Nov 2025, ...), every benchmark over exactly the same months. 3-year
   figures are annualised. Below each, the spread over EVERY month-end window
   (average / worst / best and how often MAQS beat each benchmark). Model book,
   completed months only, like the Trailing Returns card. */
/* The same windows ending on EVERY trading day, from rolling_daily.js (Host_portfolio/scratch/maqs_daily.py:
   MAQS rebuilt day by day from each month's book, pinned to the published month-ends; benchmarks from daily
   closes). Skipped quietly if the file is absent. keys = ROLLING_DAILY series names in this table's column order. */
function dailyRows(yrs, keys, span) {
  const w = typeof ROLLING_DAILY !== 'undefined' && ROLLING_DAILY.windows[`${yrs}Y`];
  if (!w) return '';
  const fmtD = d => { const [y, m, dd] = d.split('-'); return `${+dd} ${MON[+m - 1]} ${y}`; };
  const cell = v => `<td class="mono ${tone(v)}">${spct(v)}</td>`;
  const st = (lab, f) => `<tr><td class="text-muted">${lab}</td>${keys.map((k, i) => {
    const x = w.stats[k];
    return (x ? cell(f(x)) : '<td>—</td>') + (i ? '<td></td>' : '');
  }).join('')}</tr>`;
  return `
        <tr><td colspan="${span}" style="height:.4rem;border:none"></td></tr>
        <tr><td colspan="${span}" class="text-muted" style="font-size:.75rem">Every trading day: ${w.days} overlapping windows, ending ${fmtD(w.first)} … ${fmtD(w.last)}</td></tr>
        ${st('Average', x => x.avg)}${st('Worst', x => x.min)}${st('Best', x => x.max)}
        <tr><td class="text-muted">MAQS beat it</td><td></td>${keys.slice(1).map(k =>
          `<td></td><td class="mono" style="font-weight:600">${w.beat[k] ?? '—'}/${w.days} days</td>`).join('')}</tr>
        <tr><td class="text-muted">Smallest lead</td><td></td>${keys.slice(1).map(k =>
          `<td></td><td class="mono ${tone(w.lead_min[k])}">${spct(w.lead_min[k])}</td>`).join('')}</tr>`;
}

/* Plain-language header for the Rolling card: what a rolling window is, how to read the tables, and the
   win counts (month-end windows, and every-trading-day windows when rolling_daily.js is loaded). */
function rollingIntro(rows, names) {
  const yes = (k, n) => `<td class="mono ${k === n ? 'text-emerald' : ''}" style="font-weight:600">${k ?? '—'} / ${n}</td>`;
  return `
    <div style="font-size:.82rem;line-height:1.55;margin:.5rem 0 .8rem">
      <b>What is a rolling return?</b> Imagine a different investor starting on every day (or every month-end) and
      holding MAQS for exactly 1 year, or exactly 3 years. Each one gets their own result. We check <b>every possible
      start date</b>, not just one lucky calendar year, and compare each investor's return with what the same money
      would have made in each benchmark over the <b>same dates</b>.
    </div>
    <h4 style="margin:.4rem 0">How often MAQS won</h4>
    <div style="overflow-x:auto"><table class="data-table">
      <thead><tr><th>Holding period</th><th>Start dates checked</th><th>MAQS made money</th><th>MAQS worst result</th>
        ${names.map(n => `<th>Beat ${n}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(x => `<tr><td>${x.name}</td><td>${x.n} ${x.unit}</td>${yes(x.pos, x.n)}
        <td class="mono ${tone(x.worst)}">${spct(x.worst)}${x.name !== '1 Year' ? ' p.a.' : ''}</td>${x.beat.map(k => yes(k, x.n)).join('')}</tr>`).join('')}
      </tbody></table></div>
    <div class="text-muted" style="font-size:.75rem;line-height:1.6;margin:.6rem 0 .2rem">
      <b>How to read the tables below:</b>
      <b>Average</b> = what a typical investor got ·
      <b>Worst</b> = the unluckiest start date ·
      <b>Best</b> = the luckiest start date ·
      <b>vs</b> = MAQS minus that benchmark over the same dates (green = MAQS ahead) ·
      <b>MAQS beat it</b> = on how many start dates MAQS finished higher ·
      <b>Smallest lead</b> = the closest the benchmark came (negative = MAQS lost on that date) ·
      3-year figures are per year (p.a.).
    </div>`;
}

function renderRolling() {
  const card = document.getElementById('rolling-card');
  if (!card) return;
  const rows = mon();
  const ms = rows.map(r => r.trade_month);
  const mas = maList();
  const r = run();
  const series = [['MAQS', rows.map(x => x.port_ret)], [r.bench_name, rows.map(x => x.bench_ret)],
                  ...mas.map(k => [maName(k), maRets(k)])];
  const win = (xs, a, b, L) => Math.pow(xs.slice(a, b).reduce((g, v) => g * (1 + v), 1), 12 / L) - 1;
  const lastDay = m => { const d = new Date(mEnd(m)); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  const prevM = m => { const [y, n] = m.split('-').map(Number); return n === 1 ? `${y - 1}-12` : `${y}-${String(n - 1).padStart(2, '0')}`; };
  const cell = (v, bold) => `<td class="mono ${tone(v)}"${bold ? ' style="font-weight:600"' : ''}>${spct(v)}</td>`;
  const head = first => `<thead><tr><th>${first}</th><th>MAQS</th>${series.slice(1).map(([n]) =>
    `<th>${n.replace('NSE Multi Asset ', 'MA ')}</th><th>vs ${n.replace('NSE Multi Asset ', 'MA ')}</th>`).join('')}</tr></thead>`;
  const n = ms.length;
  let html = '';
  const win_sum = [];
  for (const [L, name] of [[12, '1 Year'], [36, '3 Years']]) {
    if (n < L) continue;
    const dated = [];
    for (let j = n; j >= L; j -= 12) {
      const v = series.map(([, xs]) => win(xs, j - L, j, L));
      dated.push(`<tr><td>${lastDay(prevM(ms[j - L]))} → ${lastDay(ms[j - 1])}</td>${cell(v[0], true)}${
        v.slice(1).map(b => cell(b) + cell(v[0] - b, true)).join('')}</tr>`);
    }
    const all = series.map(([, xs]) => { const o = []; for (let j = L; j <= n; j++) o.push(win(xs, j - L, j, L)); return o; });
    const avg = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
    const beat = i => all[0].filter((v, t) => v > all[i][t]).length;
    const stat = (lab, f) => `<tr><td class="text-muted">${lab}</td>${cell(f(all[0]))}${all.slice(1).map(xs => cell(f(xs)) + '<td></td>').join('')}</tr>`;
    win_sum.push({ name, n: all[0].length, unit: 'month-ends', pos: all[0].filter(v => v > 0).length, worst: Math.min(...all[0]),
                   beat: all.slice(1).map((_, i) => beat(i + 1)) });
    const w = typeof ROLLING_DAILY !== 'undefined' && ROLLING_DAILY.windows[`${L / 12}Y`];
    if (w) win_sum.push({ name, n: w.days, unit: 'trading days', pos: w.stats.MAQS.pos, worst: w.stats.MAQS.min,
                          beat: series.slice(1).map(([nm]) => w.beat[nm === r.bench_name ? 'Nifty 500' : nm]) });
    html += `
      <h4 style="margin:1rem 0 .4rem">${name}${L > 12 ? ' <span class="text-muted" style="font-size:.75rem">(annualised, % p.a.)</span>' : ''}</h4>
      <div style="overflow-x:auto"><table class="data-table">${head('Period (close → close)')}<tbody>
        ${dated.join('')}
        <tr><td colspan="${2 * series.length}" style="height:.4rem;border:none"></td></tr>
        <tr><td colspan="${2 * series.length}" class="text-muted" style="font-size:.75rem">Every month-end: ${all[0].length} overlapping ${L}-month windows, ending ${fmtMonth(ms[L - 1])} … ${fmtMonth(ms[n - 1])}</td></tr>
        ${stat('Average', avg)}${stat('Worst', xs => Math.min(...xs))}${stat('Best', xs => Math.max(...xs))}
        <tr><td class="text-muted">MAQS beat it</td><td></td>${all.slice(1).map((_, i) =>
          `<td></td><td class="mono" style="font-weight:600">${beat(i + 1)}/${all[0].length} months</td>`).join('')}</tr>
        ${dailyRows(L / 12, series.map(([nm]) => nm === r.bench_name ? 'Nifty 500' : nm), 2 * series.length)}
      </tbody></table></div>`;
  }
  if (html) html = rollingIntro(win_sum, series.slice(1).map(([nm]) => nm === r.bench_name ? 'Nifty 500' : nm.replace('NSE Multi Asset ', 'MA '))) + html;
  card.style.display = html ? '' : 'none';
  document.getElementById('rolling-sub').textContent =
    `Date-wise: periods ending ${lastDay(ms[n - 1])}, stepping back one year at a time · ` +
    `"vs" = MAQS less that benchmark over the same dates · completed months only`;
  document.getElementById('rolling-container').innerHTML = html;
}

/* Upside / downside capture vs each benchmark, monthly, completed months. Geometric: MAQS's average monthly
   return (compounded) in the benchmark's up (down) months / the benchmark's own in those months. Up 120% =
   MAQS gained 1.2x what the benchmark gained in its up months; down 20% = it took 0.2x of the falls. */
function captureOf(p, b) {
  const geo = xs => xs.length ? Math.pow(xs.reduce((g, v) => g * (1 + v), 1), 1 / xs.length) - 1 : null;
  const side = up => {
    const i = b.map((v, k) => k).filter(k => up ? b[k] > 0 : b[k] < 0);
    const gp = geo(i.map(k => p[k])), gb = geo(i.map(k => b[k]));
    return { n: i.length, cap: gp == null || !gb ? null : gp / gb };
  };
  const u = side(true), d = side(false);
  return { up: u.cap, down: d.cap, nUp: u.n, nDown: d.n, ratio: u.cap != null && d.cap ? u.cap / d.cap : null };
}

function renderCapture() {
  const card = document.getElementById('capture-card');
  if (!card) return;
  const rows = mon(), r = run(), n = rows.length;
  const p = rows.map(x => x.port_ret);
  const benches = [[r.bench_name, rows.map(x => x.bench_ret)], ...maList().map(k => [maName(k), maRets(k)])];
  const periods = [['1 Year', 12], ['3 Years', 36], ['Since inception', n]].filter(([, L]) => L <= n);
  const c = v => v == null ? '<td>—</td>' : `<td class="mono">${(v * 100).toFixed(1)}%</td>`;
  const short = nm => nm.replace('NSE Multi Asset ', 'MA ');
  document.getElementById('capture-sub').textContent =
    `Monthly, completed months to ${fmtMonth(rows[n - 1].trade_month)} · upside above 100% and downside below 100% are both good · ratio = up ÷ down`;
  document.getElementById('capture-container').innerHTML = `
    <div style="overflow-x:auto"><table class="data-table">
      <thead><tr><th>Period</th>${benches.map(([nm]) =>
        `<th colspan="3" style="text-align:center">vs ${short(nm)}</th>`).join('')}</tr>
      <tr><th></th>${benches.map(() => '<th>Upside</th><th>Downside</th><th>Ratio</th>').join('')}</tr></thead>
      <tbody>${periods.map(([lab, L]) => `<tr><td>${lab} <span class="text-muted" style="font-size:.7rem">${L} mo</span></td>${
        benches.map(([, b]) => {
          const x = captureOf(p.slice(n - L), b.slice(n - L));
          return c(x.up).replace('<td', `<td title="${x.nUp} up months"`) + c(x.down).replace('<td', `<td title="${x.nDown} down months"`)
            + `<td class="mono" style="font-weight:600">${x.ratio == null ? '—' : x.ratio.toFixed(2)}</td>`;
        }).join('')}</tr>`).join('')}
      </tbody></table></div>
    <div class="text-muted" style="font-size:.72rem;margin-top:.5rem">Few down months make the 1-year ratio jump (a downside near 0% sends it very high); the since-inception figures are the steadier read. Hover a cell for the month count.</div>`;
}

/* The muted note beside a period's label: how many months it spans, plus the
   per-year equivalent once a period runs beyond a year. A period the history
   cannot fill says so rather than showing a shorter span as if it were whole. */
function periodNote(x) {
  if (x.short) return `n/a — needs ${x.need} mo, only ${x.months} of history`;
  const ann = annualise(x.val, x.months);
  return `${x.months} mo` + (x.months > 12 && ann != null ? ` · ${pct(ann)} p.a.` : '');
}

/* ══════════════════════════════════════════════
   HEATMAP
══════════════════════════════════════════════ */
function renderHeatmapTab() {
  renderHeatmap(SLEEVE);
}

function renderHeatmap(variant) {
  const grid = {};
  const rets = portRets(state.universe, variant);
  const fy = HM_BASIS === 'fy';
  // Calendar year: Jan..Dec. Financial year (India): Apr..Mar, labelled by the year it ends (FY27 = Apr-26..Mar-27).
  const yearOf = m => { const y = +m.slice(0, 4), mo = +m.slice(5, 7); return fy ? `FY${String((mo >= 4 ? y + 1 : y) % 100).padStart(2, '0')}` : String(y); };
  const colOf = m => fy ? (+m.slice(5, 7) + 8) % 12 : +m.slice(5, 7) - 1;
  const monthAt = (yr, ci) => {
    if (!fy) return `${yr}-${String(ci + 1).padStart(2, '0')}`;
    const end = 2000 + +yr.slice(2), mo = (ci + 3) % 12 + 1;
    return `${mo >= 4 ? end - 1 : end}-${String(mo).padStart(2, '0')}`;
  };
  months().forEach((m, i) => {
    const yr = yearOf(m);
    if (!grid[yr]) grid[yr] = new Array(12).fill(null);
    grid[yr][colOf(m)] = +(rets[i] * 100).toFixed(2);
  });

  // The live month gets its own cell — shown, but kept out of the year total
  // because it is only a part-month.
  const lr = liveRow(state.universe, variant);
  const liveM = lr ? M.live.month : null;
  const liveVal = lr ? +(lr.port_ret * 100).toFixed(2) : null;
  if (liveM && !grid[yearOf(liveM)]) grid[yearOf(liveM)] = new Array(12).fill(null);

  const years = Object.keys(grid).sort((a, b) => +b.replace('FY', '') - +a.replace('FY', ''));
  let html = '<div class="heatmap-wrap"><div class="heatmap-grid">';
  html += '<div class="hm-head">Year</div>' + (fy ? [...MON.slice(3), ...MON.slice(0, 3)] : MON).map(m => `<div class="hm-head">${m}</div>`).join('')
        + '<div class="hm-head">Total</div>';

  years.forEach(yr => {
    html += `<div class="hm-year">${yr}</div>`;
    grid[yr].forEach((val, mi) => {
      const monthStr = monthAt(yr, mi);
      if (monthStr === liveM) {
        html += `<div class="hm-cell" style="background:rgba(56,189,248,0.18);color:#38bdf8;font-weight:700;
          outline:1px dashed rgba(56,189,248,.5);outline-offset:-2px"
          onclick="openHeatModal('${monthStr}')"
          title="${monthStr}: LIVE — ${liveVal > 0 ? '+' : ''}${liveVal}% month-to-date as of ${M.live.as_of}. The month is unfinished, so it is excluded from the year total and from every statistic.">${liveVal > 0 ? '+' : ''}${liveVal}</div>`;
      } else if (val === null) {
        html += `<div class="hm-cell empty" title="${monthStr}: outside the backtest window">–</div>`;
      } else {
        const bg = heatColor(val);
        const fg = Math.abs(val) > 4 ? '#fff' : 'rgba(255,255,255,0.5)';
        html += `<div class="hm-cell" style="background:${bg};color:${fg}"
          onclick="openHeatModal('${monthStr}')" title="${monthStr}: ${val}%">${val > 0 ? '+' : ''}${val}</div>`;
      }
    });
    const got = grid[yr].filter(v => v !== null);
    if (got.length) {
      const total = +((got.reduce((a, v) => a * (1 + v / 100), 1) - 1) * 100).toFixed(2);
      const bg = heatColor(total);
      const fg = Math.abs(total) > 4 ? '#fff' : 'rgba(255,255,255,0.75)';
      const liveNote = (liveM && yearOf(liveM) === yr)
        ? ` — excludes the live ${fmtMonth(liveM)} cell` : '';
      html += `<div class="hm-cell hm-total" style="background:${bg};color:${fg}"
        title="${yr} compounded over the ${got.length} completed month(s) inside the window: ${total}%${liveNote}">${total > 0 ? '+' : ''}${total}</div>`;
    } else {
      html += '<div class="hm-cell empty"></div>';
    }
  });

  html += '</div></div>';
  const btn = (k, lab) => `<button class="nav-btn${HM_BASIS === k ? ' active' : ''}" style="font-size:.72rem;padding:.3rem .7rem"
    onclick="HM_BASIS='${k}';renderHeatmap(SLEEVE)">${lab}</button>`;
  const bar = `<div style="display:flex;gap:.4rem;align-items:center;margin:0 0 .7rem">
    ${btn('cal', 'Calendar year (Jan–Dec)')}${btn('fy', 'Financial year (Apr–Mar)')}</div>`;
  document.getElementById('heatmap-container').innerHTML = bar + html + heatYearTable(years, yearOf, rets);
}

/* Year totals under the heatmap: MAQS vs every benchmark, compounded over the completed months of each calendar
   or financial year (live month left out, as in the heatmap's Total column). */
let HM_BASIS = 'cal';
function heatYearTable(years, yearOf, rets) {
  const ms = months(), r = run();
  const series = [['MAQS', rets], ['Nifty 500', benchRets()], ...maList().map(k => [maName(k).replace('NSE Multi Asset ', 'MA '), maRets(k)])];
  const tot = (xs, yr) => { const v = ms.map((m, i) => yearOf(m) === yr ? xs[i] : null).filter(x => x != null);
                            return v.length ? { r: v.reduce((g, x) => g * (1 + x), 1) - 1, n: v.length } : null; };
  const cell = (v, b) => `<td class="mono ${tone(v)}"${b ? ' style="font-weight:600"' : ''}>${spct(v)}</td>`;
  const rows = years.map(yr => {
    const t = series.map(([, xs]) => tot(xs, yr)); if (!t[0]) return '';
    const lab = HM_BASIS === 'fy' ? `${yr} <span class="text-muted" style="font-size:.7rem">Apr-${+yr.slice(2) - 1}–Mar-${yr.slice(2)}</span>` : yr;
    return `<tr><td>${lab}${t[0].n < 12 ? ` <span class="text-muted" style="font-size:.7rem">(${t[0].n} mo)</span>` : ''}</td>${
      t.map((x, i) => cell(x?.r, !i)).join('')}${cell(t[0].r - t[1].r, true)}</tr>`;
  }).join('');
  return `<h4 style="margin:1.2rem 0 .4rem">${HM_BASIS === 'fy' ? 'Financial-year' : 'Calendar-year'} returns vs benchmarks</h4>
    <div style="overflow-x:auto"><table class="data-table"><thead><tr><th>${HM_BASIS === 'fy' ? 'Financial year' : 'Year'}</th>${
      series.map(([n]) => `<th>${n}</th>`).join('')}<th>MAQS vs Nifty 500</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="text-muted" style="font-size:.72rem;margin-top:.4rem">Completed months only, compounded; a year with fewer than 12 months shows its month count.</div>`;
}

function heatColor(val) {
  if (val > 0) return `rgba(16,185,129,${Math.min(val / 10, 0.85)})`;
  return `rgba(244,63,94,${Math.min(Math.abs(val) / 10, 0.85)})`;
}

/* Return for one universe/sleeve in a given month, live month included. */
function retIn(u, v, monthStr) {
  if (M.live && monthStr === M.live.month) return M.live.runs[`${u}_${v}`]?.port_ret ?? null;
  const i = months(u).indexOf(monthStr);
  return i < 0 ? null : portRets(u, v)[i];
}
/* The month's return for a benchmark index. Used for MAQS's own benchmark and
   for the two index context rows in the drill-down. Those two read other
   universes' runs purely for their bench_ret, so this returns null rather than
   throwing if a universe is not present in data.js. */
function benchIn(u, monthStr) {
  if (M.live && monthStr === M.live.month) return M.live.runs[`${u}_${SLEEVE}`]?.bench_ret ?? null;
  if (!M.monthly[`${u}_${SLEEVE}`]) return null;
  const i = months(u).indexOf(monthStr);
  return i < 0 ? null : benchRets(u)[i];
}

let modalHolds = [];

/* The book that produced a heatmap cell: the month's KPIs, the strategy's return,
   and the actual holdings with their contributions. */
function openHeatModal(monthStr) {
  const isLive = M.live && monthStr === M.live.month;
  if (!isLive && months().indexOf(monthStr) < 0) return;

  const v = SLEEVE;
  const key = `${state.universe}_${v}`;
  const bench = benchIn(state.universe, monthStr);
  const bm = M.bullion_monthly, bi = isLive ? -1 : bm.months.indexOf(monthStr);
  const goldVal = isLive ? M.live.gold : (bi >= 0 ? bm.gold_bh[bi] : null);
  const silverVal = isLive ? M.live.silver : (bi >= 0 ? bm.silver_bh[bi] : null);

  const meta = (typeof MONTH_META !== 'undefined' && MONTH_META[key]?.[monthStr]) || {};
  const holds = ((typeof MONTHLY_HOLDINGS !== 'undefined' && MONTHLY_HOLDINGS[key]?.[monthStr]) || [])
    .map(h => ({ ...h, sec: h.m ? (h.s === 'GOLDBEES' ? 'Bullion - Gold ETF' : 'Bullion - Silver ETF')
                                : ((typeof SECTOR_MAP !== 'undefined' && SECTOR_MAP[h.s]) || '—') }));
  modalHolds = holds;

  document.getElementById('modal-month').textContent =
    fmtMonth(monthStr) + (isLive ? `  ·  LIVE, month-to-date as of ${M.live.as_of}` : '');

  /* ── month KPI strip ── */
  const kpiHtml = `
    <div class="modal-row" style="background:rgba(34,211,238,0.05);border-radius:.5rem;padding:.75rem;grid-template-columns:repeat(3,1fr)">
      <div>
        <div class="modal-metric">Nifty 50</div>
        <div class="modal-val" style="color:#94a3b8">${spct(benchIn('N50', monthStr))}</div>
      </div>
      <div>
        <div class="modal-metric">Nifty 500</div>
        <div class="modal-val" style="color:#94a3b8">${spct(benchIn('N500', monthStr))}</div>
      </div>
      ${M.ma_bench ? Object.keys(M.ma_bench).map(k => `<div>
        <div class="modal-metric">${maName(k)}</div>
        <div class="modal-val" style="color:${MA_COLORS[k]}">${spct(M.ma_bench[k].rets[monthStr] ?? (isLive ? maLive(k) : null))}</div>
      </div>`).join('') : ''}
      <div>
        <div class="modal-metric">Portfolio Beta</div>
        <div class="modal-val" style="color:var(--gold)">${num(meta.port_beta)}</div>
      </div>
      <div>
        <div class="modal-metric">Ex-Ante Sharpe</div>
        <div class="modal-val" style="color:#22d3ee">${num(meta.exante_sharpe)}</div>
      </div>
    </div>`;

  /* ── the strategy's return for the month ── */
  const sleeveHtml = '<div style="margin-top:1rem">' + VKEYS.map(k => {
    const val = retIn(state.universe, k, monthStr);
    if (val == null) return '';
    const vs = bench == null ? null : val - bench;
    return `<div class="modal-row" style="background:rgba(34,211,238,.06);border-radius:.4rem">
      <div><div class="modal-metric" style="color:${VARIANTS[k].color}">${VARIANTS[k].label}</div></div>
      <div>
        <div class="modal-metric">Return</div>
        <div class="modal-val" style="color:${val >= 0 ? '#10b981' : '#f43f5e'}">${spct(val)}</div>
      </div>
      <div>
        <div class="modal-metric">vs ${run().bench_name}</div>
        <div class="modal-val" style="color:${vs == null ? '#64748b' : (vs >= 0 ? '#10b981' : '#f43f5e')}">${vs == null ? 'N/A' : spct(vs)}</div>
      </div>
    </div>`;
  }).join('') + `
    <div class="modal-row">
      <div><div class="modal-metric" style="color:#f4b942">GOLDBEES</div></div>
      <div><div class="modal-metric">Return</div>
        <div class="modal-val" style="color:${(goldVal ?? 0) >= 0 ? '#10b981' : '#f43f5e'}">${spct(goldVal)}</div></div>
      <div><div class="modal-metric" style="color:#9fb3c8">SILVERBEES</div>
        <div class="modal-val" style="color:${(silverVal ?? 0) >= 0 ? '#10b981' : '#f43f5e'}">${spct(silverVal)}</div></div>
    </div>
    ${isLive ? `<div class="modal-row"><div><div class="modal-metric" style="color:#38bdf8">
      This month is still running — everything here is month-to-date and is not used in any
      statistic on this site.</div></div></div>` : ''}
  </div>`;

  /* ── the book that produced it ── */
  const portRet = meta.port_ret != null ? meta.port_ret : (retIn(state.universe, v, monthStr) * 100);
  const held = meta.held_contrib, exited = meta.exited_contrib;
  const sgnPct = (x, d = 2) => x == null ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d) + '%';
  const col = x => x == null ? 'text-muted' : (x >= 0 ? 'text-emerald' : 'text-rose');

  const holdingsHtml = `
    <div style="margin-top:1.25rem">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.5rem;margin-bottom:.6rem">
        <div class="modal-metric">${VARIANTS[v].label} — ${holds.length} Holding${holds.length === 1 ? '' : 's'}</div>
        ${holds.length ? `<div style="display:flex;align-items:center;gap:.5rem">
          <span class="modal-metric">Invest</span>
          <span class="mono" style="color:var(--slate)">₹</span>
          <input id="inv-amt" type="number" min="0" step="10000" value="${sharedInvest}" oninput="recalcInvest()"
            style="width:130px;background:rgba(255,255,255,.05);border:1px solid var(--border);border-radius:.4rem;
                   color:var(--cyan);font-family:var(--mono);font-weight:700;padding:.35rem .5rem;font-size:.8rem">
        </div>` : ''}
      </div>
      ${holds.length ? `
      <div style="border:1px solid var(--border);border-radius:.5rem;overflow:hidden">
        <table class="data-table mini-table">
          <colgroup>
            <col style="width:4%"><col style="width:14%"><col style="width:16%"><col style="width:8%"><col style="width:8%"><col style="width:9%"><col style="width:9%"><col style="width:11%"><col style="width:7%"><col style="width:14%">
          </colgroup>
          <thead><tr>
            <th>#</th><th>Stock</th><th>Sector</th>
            <th title="Target weight in the model book.">Weight</th>
            <th title="What that weight actually becomes once your amount is rounded to whole shares, with a one-share floor.">Actual</th>
            <th title="Price move across the trade month: open to close.">Return</th>
            <th title="Your achieved weight × the stock's return — its contribution to the return on YOUR amount.">Contrib</th>
            <th title="Execution price for this month — the open of the trade month, what the book was entered at. Quantities are sized against this.">Buy Price</th>
            <th>Qty</th><th>Amount</th>
          </tr></thead>
          <tbody>
            ${holds.map((h, i) => `<tr${h.m ? ' style="background:rgba(244,185,66,.08)"' : ''}>
              <td class="text-muted mono" style="font-size:.65rem">${i + 1}</td>
              <td class="mono" style="font-weight:700;color:${h.m ? '#f4b942' : 'inherit'}">${h.s}${capTag(h.s)}</td>
              <td class="text-muted" style="font-size:.68rem">${h.sec}</td>
              <td class="mono text-muted">${h.w != null ? h.w + '%' : '—'}</td>
              <td class="mono" id="iw${i}">—</td>
              <td class="mono ${col(h.r)}">${sgnPct(h.r)}</td>
              <td class="mono" id="ic${i}">—</td>
              <td class="mono"${h.a != null && h.p != null && Math.abs(h.a / h.p - 1) > 0.02
                  ? ` title="Entered at ${money(h.p)}. The engine's carried cost basis is ${money(h.a)} — it has held this position across earlier months, which is why its contribution is not simply weight × return."` : ''}>${h.p != null ? money(h.p) : '—'}</td>
              <td class="mono text-cyan" id="iq${i}" style="font-weight:700">—</td>
              <td class="mono text-emerald" id="ia${i}">—</td>
            </tr>`).join('')}
          </tbody>
          <tfoot>
            <tr style="border-top:2px solid var(--border)">
              <td colspan="6" class="text-muted" style="font-size:.68rem;text-align:right" id="inv-ret-label">Return on your amount</td>
              <td class="mono" id="inv-ret" style="font-weight:700">—</td>
              <td></td>
              <td class="text-muted" style="font-size:.68rem;text-align:right">Invested</td>
              <td class="mono text-emerald" id="inv-total" style="font-weight:700">—</td>
            </tr>
            <tr>
              <td colspan="6" class="text-muted" style="font-size:.65rem;text-align:right;opacity:.8">
                whole shares, minimum 1 of each — so achieved weights differ from target</td>
              <td></td><td></td>
              <td class="text-muted" style="font-size:.68rem;text-align:right" id="inv-cash-label">Cash Left</td>
              <td class="mono" id="inv-cash" style="color:var(--slate)">—</td>
            </tr>
            <tr style="border-top:2px solid var(--border)">
              <td colspan="6" class="text-muted" style="font-size:.68rem;text-align:right">Model book — held positions</td>
              <td class="mono ${col(held)}">${sgnPct(held)}</td><td colspan="3"></td>
            </tr>
            <tr>
              <td colspan="6" class="text-muted" style="font-size:.68rem;text-align:right"
                  title="P&amp;L booked on positions that left the portfolio this month — they are no longer in the book above, so they appear here.">Model book — positions exited</td>
              <td class="mono ${col(exited)}">${sgnPct(exited)}</td><td colspan="3"></td>
            </tr>
            <tr>
              <td colspan="6" class="text-muted" style="font-size:.68rem;text-align:right"
                  title="The engine's own result for the month, on its Rs.1 Cr book where share rounding is immaterial.">Portfolio return (month, model)</td>
              <td class="mono ${col(portRet)}" style="font-weight:700">${sgnPct(portRet)}</td><td colspan="3"></td>
            </tr>
          </tfoot>
        </table>
      </div>` : `<div class="text-muted" style="font-size:.75rem">No holdings snapshot for this month.</div>`}
    </div>`;

  document.getElementById('modal-body').innerHTML = kpiHtml + sleeveHtml + holdingsHtml;
  document.getElementById('hmModal').classList.add('open');
  recalcInvest();
}
window.openHeatModal = openHeatModal;

/* Size a book for a real rupee amount, shared by the drill-down and the Live
   Portfolio tab so the amount carries between them.

   Two rules make this differ from the model book:
     - whole shares only, and at least ONE of every holding, so nothing the
       model holds gets rounded away;
     - the achieved weights are therefore not the target weights, so the
       contributions and the portfolio return are recomputed from what was
       actually bought rather than scaled down from the engine's Rs.1 Cr book,
       where the same rounding is immaterial.

   At small amounts a high-priced name can only be bought in a lump, so its
   achieved weight overshoots its target and the book can cost more than the
   amount entered. Both effects are surfaced rather than hidden. */
let sharedInvest = 100000;
const MIN_QTY = 1;

function sizeBook(holds, amount) {
  const rows = holds.map(h => {
    if (h.p == null || h.p <= 0 || h.w == null || !amount) {
      return { h, qty: null, value: 0, actualW: null, contrib: null };
    }
    const qty = Math.max(MIN_QTY, Math.floor(amount * (h.w / 100) / h.p));
    return { h, qty, value: qty * h.p, actualW: null, contrib: null };
  });
  const invested = rows.reduce((a, r) => a + r.value, 0);
  rows.forEach(r => {
    if (r.qty == null || invested <= 0) return;
    r.actualW = r.value / invested * 100;
    if (r.h.r != null) r.contrib = r.actualW / 100 * r.h.r;
  });
  const ret = rows.some(r => r.contrib != null)
    ? rows.reduce((a, r) => a + (r.contrib || 0), 0) : null;
  return { rows, invested, ret, cash: amount - invested };
}

/* Paint a sized book into a table. `ids` gives the per-row cell prefixes and the
   footer element ids, so the drill-down and the Live Portfolio tab share this. */
function paintSizing(holds, amount, ids) {
  const sized = sizeBook(holds, amount);

  sized.rows.forEach((r, i) => {
    const set = (id, txt, cls) => {
      const e = document.getElementById(id + i);
      if (!e) return;
      e.textContent = txt;
      if (cls !== undefined) e.className = cls;
    };
    if (r.qty == null) { set(ids.qty, '—'); set(ids.amt, '—'); set(ids.contrib, '—', 'mono text-muted'); return; }
    set(ids.qty, r.qty.toLocaleString('en-IN'));
    set(ids.amt, money(r.value));
    set(ids.contrib, r.contrib == null ? '—' : (r.contrib >= 0 ? '+' : '') + r.contrib.toFixed(2) + '%',
        'mono ' + (r.contrib == null ? 'text-muted' : (r.contrib >= 0 ? 'text-emerald' : 'text-rose')));
    const wEl = document.getElementById(ids.wt + i);
    if (wEl && r.actualW != null) {
      wEl.textContent = r.actualW.toFixed(2) + '%';
      wEl.title = `Target weight ${r.h.w}% — achieved ${r.actualW.toFixed(2)}% once rounded to whole shares`;
      const off = Math.abs(r.actualW - r.h.w);
      wEl.className = 'mono' + (off > 2 ? ' text-rose' : '');
    }
  });

  const put = (id, txt, cls) => {
    const e = document.getElementById(id);
    if (!e) return;
    e.textContent = txt;
    if (cls !== undefined) e.className = cls;
  };
  put(ids.total, money(sized.invested));
  put(ids.ret, sized.ret == null ? '—' : (sized.ret >= 0 ? '+' : '') + sized.ret.toFixed(2) + '%',
      'mono ' + (sized.ret == null ? 'text-muted' : (sized.ret >= 0 ? 'text-emerald' : 'text-rose')));
  put(ids.retLabel, `${ids.retText || 'Return on your'} ${money(amount)}`);

  // With a one-share floor the book can cost more than the amount entered.
  const over = sized.cash < 0;
  put(ids.cashLabel, over ? 'Additional needed for 1 share of each' : 'Cash Left');
  put(ids.cash, money(Math.abs(sized.cash)), 'mono ' + (over ? 'text-rose' : ''));
  return sized;
}

const MODAL_IDS = {
  qty: 'iq', amt: 'ia', contrib: 'ic', wt: 'iw',
  total: 'inv-total', ret: 'inv-ret', retLabel: 'inv-ret-label',
  cash: 'inv-cash', cashLabel: 'inv-cash-label'
};
const PORT_IDS = {
  qty: 'pq', amt: 'pa', contrib: 'pc', wt: 'pw',
  total: 'pinv-total', ret: 'pinv-ret', retLabel: 'pinv-ret-label',
  cash: 'pinv-cash', cashLabel: 'pinv-cash-label',
  retText: 'Month-to-date on your'
};

function recalcInvest() {
  const el = document.getElementById('inv-amt');
  sharedInvest = el ? (+el.value || 0) : sharedInvest;
  paintSizing(modalHolds, sharedInvest, MODAL_IDS);
}
window.recalcInvest = recalcInvest;

/* ══════════════════════════════════════════════
   RISK & REWARD
══════════════════════════════════════════════ */
function renderRisk() {
  const ms = months().map(fmtMonth);

  mkChart('equityMain', 'line', {
    labels: ms,
    datasets: [
      ...VKEYS.map(v => ({
        label: VARIANTS[v].label,
        data: growth(portRets(state.universe, v)),
        borderColor: VARIANTS[v].color,
        backgroundColor: VARIANTS[v].color + '22',
        borderWidth: v === state.variant ? 3 : 1.5,
        tension: 0.25, fill: false
      })),
      {
        label: run().bench_name, data: growth(benchRets()),
        borderColor: BENCH_COLOR, borderDash: [6, 4], borderWidth: 1.5, tension: 0.25, fill: false
      },
      ...maLines(growth)
    ]
  }, {
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ₹${c.parsed.y.toFixed(2)}` } } },
    scales: { y: { ticks: { callback: v => '₹' + v.toFixed(1) } } }
  });

  mkChart('drawdownChart', 'line', {
    labels: ms,
    datasets: VKEYS.map(v => ({
      label: VARIANTS[v].label,
      data: underwater(portRets(state.universe, v)),
      borderColor: VARIANTS[v].color,
      backgroundColor: VARIANTS[v].color + '33',
      borderWidth: v === state.variant ? 2.5 : 1.2,
      pointRadius: 0, tension: 0.2, fill: v === state.variant
    })).concat([{
      label: run().bench_name, data: underwater(benchRets()),
      borderColor: BENCH_COLOR, borderDash: [6, 4], borderWidth: 1.2, pointRadius: 0, fill: false
    }], maLines(underwater))
  }, {
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.parsed.y.toFixed(2)}%` } } },
    scales: { y: { ticks: { callback: v => v.toFixed(0) + '%' } } }
  });

  mkChart('rollingChart', 'line', {
    labels: ms,
    datasets: [
      { label: VARIANTS[state.variant].label, data: rolling(portRets()),
        borderColor: VARIANTS[state.variant].color, backgroundColor: VARIANTS[state.variant].color + '33',
        borderWidth: 2.5, pointRadius: 0, tension: 0.25, fill: true, spanGaps: false },
      { label: run().bench_name, data: rolling(benchRets()),
        borderColor: BENCH_COLOR, borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0, tension: 0.25, fill: false },
      ...maLines(rolling)
    ]
  }, {
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.parsed.y == null ? '—' : c.parsed.y.toFixed(2) + '%'}` } } },
    scales: { y: { ticks: { callback: v => v.toFixed(0) + '%' } } }
  });

  const cols = [
    ['VaR 95%', r => pct(r.var95)], ['CVaR 95%', r => pct(r.cvar95)],
    ['VaR 99%', r => pct(r.var99)], ['CVaR 99%', r => pct(r.cvar99)],
    ['Worst Month', r => pct(r.worst_month)], ['Best Month', r => pct(r.best_month)],
    ['Downside Dev', r => pct(r.downside_dev)], ['DD Recovery', r => r.dd_duration + ' mo']
  ];
  document.getElementById('tailTable').innerHTML = `
    <thead><tr><th>Sleeve</th>${cols.map(c => `<th>${c[0]}</th>`).join('')}</tr></thead>
    <tbody>${VKEYS.map(v => {
      const r = M.runs[`${state.universe}_${v}`];
      return `<tr${v === state.variant ? ' style="background:rgba(34,211,238,.06)"' : ''}>
        <td><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${VARIANTS[v].color};margin-right:.5rem"></span>${VARIANTS[v].short}</td>
        ${cols.map(c => `<td class="mono">${c[1](r)}</td>`).join('')}
      </tr>`;
    }).join('')}</tbody>`;

  const edges = [-Infinity, -0.10, -0.05, -0.02, 0, 0.02, 0.05, 0.10, Infinity];
  const labels = ['< -10%', '-10..-5%', '-5..-2%', '-2..0%', '0..2%', '2..5%', '5..10%', '> 10%'];
  const bucket = rets => {
    const c = new Array(labels.length).fill(0);
    rets.forEach(r => {
      for (let i = 0; i < edges.length - 1; i++) {
        if (r > edges[i] && r <= edges[i + 1]) { c[i]++; break; }
      }
    });
    return c;
  };
  mkChart('distChart', 'bar', {
    labels,
    datasets: [
      { label: 'MAQS', data: bucket(portRets()),
        backgroundColor: VARIANTS[SLEEVE].color + 'cc' },
      // Was an Equity Only overlay; with one sleeve the benchmark is the
      // comparison that remains meaningful.
      { label: run().bench_name, data: bucket(benchRets()),
        backgroundColor: BENCH_COLOR + '88' }
    ]
  }, {
    scales: { y: { title: { display: true, text: 'Months' }, ticks: { precision: 0 } } }
  });
}

/* ══════════════════════════════════════════════
   PERFORMANCE METRICS
══════════════════════════════════════════════ */
function renderMetrics() {
  document.getElementById('variantTableBody').innerHTML = VKEYS.map(v => {
    const r = M.runs[`${state.universe}_${v}`];
    return `<tr${v === state.variant ? ' style="background:rgba(34,211,238,.06)"' : ''}>
      <td><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${VARIANTS[v].color};margin-right:.5rem"></span>${r.variant_name}</td>
      <td class="mono">${pct(r.stock_w, 0)}</td>
      <td class="mono" style="color:#f4b942">${pct(r.gold_w, 0)}</td>
      <td class="mono" style="color:#9fb3c8">${pct(r.silver_w, 0)}</td>
      <td class="mono text-emerald">${pct(r.cagr)}</td>
      <td class="mono ${tone(r.alpha_ann)}">${spct(r.alpha_ann)}</td>
      <td class="mono">${pct(r.vol)}</td>
      <td class="mono text-cyan">${num(r.sharpe)}</td>
      <td class="mono">${num(r.sortino)}</td>
      <td class="mono">${num(r.calmar)}</td>
      <td class="mono text-rose">${pct(r.max_dd)}</td>
      <td class="mono">${num(r.beta)}</td>
      <td class="mono">${pct(r.win_rate, 1)}</td>
    </tr>`;
  }).join('');

  // Radar axes are min-max normalised across the four sleeves, so the shape shows
  // relative standing within this universe, not an absolute score.
  const axes = [
    ['CAGR', r => r.cagr], ['Sharpe', r => r.sharpe], ['Sortino', r => r.sortino],
    ['Calmar', r => r.calmar], ['Low Drawdown', r => r.max_dd],
    ['Low Volatility', r => -r.vol], ['Win Rate', r => r.win_rate]
  ];
  const raw = VKEYS.map(v => axes.map(a => a[1](M.runs[`${state.universe}_${v}`])));
  const norm = raw.map(row => row.map((val, j) => {
    const col = raw.map(r => r[j]);
    const lo = Math.min(...col), hi = Math.max(...col);
    return hi === lo ? 75 : 35 + 65 * (val - lo) / (hi - lo);
  }));

  mkChart('radarChart', 'radar', {
    labels: axes.map(a => a[0]),
    datasets: VKEYS.map((v, i) => ({
      label: VARIANTS[v].short, data: norm[i],
      borderColor: VARIANTS[v].color, backgroundColor: VARIANTS[v].color + '25',
      borderWidth: v === state.variant ? 2.5 : 1.2, pointRadius: 2
    }))
  }, {
    scales: {
      r: {
        beginAtZero: true, max: 100,
        grid: { color: 'rgba(148,163,184,0.15)' },
        angleLines: { color: 'rgba(148,163,184,0.15)' },
        pointLabels: { font: { size: 10 } },
        ticks: { display: false }
      }
    },
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: rank score ${c.parsed.r.toFixed(0)}/100` } } }
  });

  const rowsSpec = [
    ['Months', r => r.months, 'Length of the common backtest window'],
    ['Total Return', r => pct(r.total_return), 'Compounded over the window'],
    ['Growth of ₹1', r => '₹' + num(r.growth_of_1), ''],
    ['CAGR', r => pct(r.cagr), 'Annualised'],
    ['Benchmark CAGR', r => pct(r.bench_cagr), ''],
    ['Alpha (ann.)', r => spct(r.alpha_ann), 'CAGR less benchmark CAGR'],
    ['Volatility', r => pct(r.vol), 'Annualised stdev of monthly returns'],
    ['Benchmark Volatility', r => pct(r.bench_vol), ''],
    ['Downside Deviation', r => pct(r.downside_dev), ''],
    ['Sharpe', r => num(r.sharpe), `Risk-free ${pct(run().rf_avg, 2)} avg over the window`],
    ['Sortino', r => num(r.sortino), ''],
    ['Calmar', r => num(r.calmar), 'CAGR / |Max DD|'],
    ['Max Drawdown', r => pct(r.max_dd), ''],
    ['Benchmark Max DD', r => pct(r.bench_max_dd), ''],
    ['Drawdown Duration', r => r.dd_duration + ' mo', 'Longest underwater stretch'],
    ['Win Rate', r => pct(r.win_rate, 1), 'Share of positive months'],
    ['Profit Factor', r => num(r.profit_factor), 'Sum of gains / sum of losses'],
    ['Best Month', r => pct(r.best_month), ''],
    ['Worst Month', r => pct(r.worst_month), ''],
    ['Avg Gain', r => pct(r.avg_gain), ''],
    ['Avg Loss', r => pct(r.avg_loss), ''],
    ['Expectancy', r => pct(r.expectancy), 'Mean monthly return'],
    ['Beta', r => num(r.beta), 'Realised, vs benchmark'],
    ['Correlation', r => num(r.corr_bench), 'vs benchmark'],
    ['Tracking Error', r => pct(r.tracking_error), ''],
    ['Information Ratio', r => num(r.info_ratio), ''],
    ['VaR 95%', r => pct(r.var95), 'Monthly'],
    ['CVaR 95%', r => pct(r.cvar95), ''],
    ['VaR 99%', r => pct(r.var99), ''],
    ['CVaR 99%', r => pct(r.cvar99), ''],
    ['Ex-Ante Sharpe (avg)', r => num(r.exante_sharpe_avg), "Engine's forecast at formation"],
    ['Ex-Ante Sortino (avg)', r => num(r.exante_sortino_avg), ''],
    ['Ex-Ante Beta (latest)', r => num(r.exante_beta_current), ''],
    ['Avg Positions', r => num(r.avg_stocks, 1), 'Names in the book, monthly average'],
    // Same strategy, measured against each NSE Multi Asset index (model book).
    ...maList().flatMap(k => [
      [`${maName(k)} CAGR`, () => pct(maMetrics(k).bench_cagr), 'Benchmark, same window'],
      [`Alpha vs ${maName(k)}`, () => spct(maMetrics(k).alpha_ann), 'CAGR less this index CAGR'],
      [`${maName(k)} Volatility`, () => pct(maMetrics(k).bench_vol), ''],
      [`${maName(k)} Max DD`, () => pct(maMetrics(k).bench_max_dd), ''],
      [`Beta vs ${maName(k)}`, () => num(maMetrics(k).beta), 'Realised']
    ])
  ];

  document.getElementById('execTable').innerHTML = `
    <thead><tr><th>Metric</th>${VKEYS.map(v =>
      `<th style="color:${VARIANTS[v].color}">${VARIANTS[v].short}</th>`).join('')}<th>Note</th></tr></thead>
    <tbody>${rowsSpec.map(([label, fn, note]) => `
      <tr>
        <td>${label}</td>
        ${VKEYS.map(v => `<td class="mono">${fn(M.runs[`${state.universe}_${v}`])}</td>`).join('')}
        <td class="text-muted" style="font-size:.68rem">${note}</td>
      </tr>`).join('')}</tbody>`;

  renderPeriodRatios();

  // The cross-universe table is gone: MAQS reports one universe, so a table
  // whose rows were Nifty 50 / Nifty 500 / All Indices / High Quality had
  // nothing left to compare.
}

/* Ratios by period (1Y / 3Y / 5Y / since inception) for MAQS and each benchmark, plus MAQS-vs-benchmark ratios.
   Model book, completed months, actual monthly risk-free. Same formulas as computeMetrics; adds downside deviation
   of excess returns (the Sortino denominator), Jensen alpha, Treynor, R², capture and months beaten.
   Mirrors Host_portfolio/scratch/maqs_metrics_periods.py. */
let RATIO_PERIOD = 0;
function renderPeriodRatios() {
  const el = document.getElementById('ratiosContainer');
  if (!el) return;
  const rows = mon(), n = rows.length, r = run();
  const P = rows.map(x => x.port_ret), RF = rows.map(x => x.rf);
  const series = [['MAQS', P], ['Nifty 500', rows.map(x => x.bench_ret)],
                  ...maList().map(k => [maName(k).replace('NSE Multi Asset ', 'MA '), maRets(k)])];
  const periods = [['1 Year', 12], ['3 Years', 36], ['5 Years', 60], ['Since inception', n]];
  if (RATIO_PERIOD >= periods.length || periods[RATIO_PERIOD][1] > n) RATIO_PERIOD = 0;
  const L = periods[RATIO_PERIOD][1], sl = a => a.slice(n - L);
  const rf = sl(RF), mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const own = series.map(([, xs]) => {
    const x = sl(xs), m = computeMetrics(x, x, rf), ex = x.map((v, i) => v - rf[i] / 12);
    return { ...m, dd: Math.sqrt(mean(ex.map(v => Math.min(v, 0) ** 2))) * Math.sqrt(12), pos: x.filter(v => v > 0).length };
  });
  const rel = series.slice(1).map(([, xs]) => {
    const b = sl(xs), x = sl(P), m = computeMetrics(x, b, rf), c = captureOf(x, b);
    const ra = mean(x.map((v, i) => v - rf[i] / 12)) * 12, rb = mean(b.map((v, i) => v - rf[i] / 12)) * 12;
    return { ...m, r2: m.corr_bench ** 2, jensen: ra - m.beta * rb, treynor: ra / m.beta, cap: c,
             beat: x.filter((v, i) => v > b[i]).length };
  });
  const N = v => `<td class="mono">${num(v)}</td>`, Pc = v => `<td class="mono">${pct(v)}</td>`, S = v => `<td class="mono ${tone(v)}">${spct(v)}</td>`;
  const ownRow = (lab, f, note = '') => `<tr><td>${lab}</td>${own.map((m, i) => f(m, i)).join('')}<td class="text-muted" style="font-size:.68rem">${note}</td></tr>`;
  const relRow = (lab, f, note = '') => `<tr><td>${lab}</td><td class="text-muted">—</td>${rel.map(f).join('')}<td class="text-muted" style="font-size:.68rem">${note}</td></tr>`;
  const sec = t => `<tr><td colspan="${series.length + 2}" style="font-weight:700;padding-top:.8rem">${t}</td></tr>`;
  const btn = (i, [lab, Lp]) => Lp > n
    ? `<button class="nav-btn" disabled style="font-size:.72rem;padding:.3rem .7rem;opacity:.45" title="Needs ${Lp} completed months; ${n} so far">${lab} (n/a)</button>`
    : `<button class="nav-btn${i === RATIO_PERIOD ? ' active' : ''}" style="font-size:.72rem;padding:.3rem .7rem" onclick="RATIO_PERIOD=${i};renderPeriodRatios()">${lab}</button>`;
  el.innerHTML = `
    <div style="display:flex;gap:.4rem;flex-wrap:wrap;margin:0 0 .6rem">${periods.map((p, i) => btn(i, p)).join('')}</div>
    <div class="text-muted" style="font-size:.75rem;margin-bottom:.5rem">${L} completed months, ${fmtMonth(rows[n - L].trade_month)} – ${fmtMonth(rows[n - 1].trade_month)} · risk-free ${pct(mean(rf), 2)} avg</div>
    <div style="overflow-x:auto"><table class="data-table">
      <thead><tr><th>Metric</th>${series.map(([nm], i) => `<th${i ? '' : ' style="color:var(--cyan)"'}>${nm}</th>`).join('')}<th>Meaning</th></tr></thead>
      <tbody>
        ${sec('Return & risk')}
        ${ownRow('Total return', m => S(m.total_return))}
        ${ownRow('CAGR', m => S(m.cagr), 'Average growth per year')}
        ${ownRow('Volatility', m => Pc(m.vol), 'How much returns swing (annualised)')}
        ${ownRow('Downside deviation', m => Pc(m.dd), 'Losing-side swings only')}
        ${ownRow('Sharpe', m => N(m.sharpe), 'Return above risk-free per unit of risk; >1 good')}
        ${ownRow('Sortino', m => N(m.sortino), 'Like Sharpe, counts only losing swings')}
        ${ownRow('Max drawdown', m => S(m.max_dd), 'Worst peak-to-low fall (month-ends)')}
        ${ownRow('Calmar', m => N(m.calmar), 'CAGR ÷ |max drawdown|')}
        ${ownRow('Best month', m => S(m.best_month))}
        ${ownRow('Worst month', m => S(m.worst_month))}
        ${ownRow('Positive months', m => `<td class="mono">${m.pos}/${L}</td>`)}
        ${ownRow('VaR 95% (monthly)', m => S(m.var95), 'Loss exceeded in 1 month out of 20')}
        ${ownRow('CVaR 95% (monthly)', m => S(m.cvar95), 'Average loss in those worst months')}
        ${sec('MAQS measured against each benchmark')}
        ${relRow('Beta', m => N(m.beta), 'MAQS move when the benchmark moves 1%')}
        ${relRow('Correlation', m => N(m.corr_bench), 'How closely MAQS follows it')}
        ${relRow('R²', m => N(m.r2), 'Share of MAQS moves explained by it')}
        ${relRow('Jensen alpha', m => S(m.jensen), 'Extra return after allowing for beta (p.a.)')}
        ${relRow('Excess CAGR', m => S(m.alpha_ann), 'MAQS CAGR less its CAGR')}
        ${relRow('Tracking error', m => Pc(m.tracking_error), 'How far MAQS strays from it')}
        ${relRow('Information ratio', m => N(m.info_ratio), 'Extra return ÷ tracking error; >1 excellent')}
        ${relRow('Treynor', m => N(m.treynor), 'Return above risk-free per unit of beta')}
        ${relRow('Upside capture', m => Pc(m.cap.up), 'Share of its up-months gain; >100% good')}
        ${relRow('Downside capture', m => Pc(m.cap.down), 'Share of its down-months loss; <100% good')}
        ${relRow('Capture ratio', m => N(m.cap.ratio), 'Upside ÷ downside; >1 good')}
        ${relRow('Months MAQS beat it', m => `<td class="mono">${m.beat}/${L}</td>`)}
      </tbody></table></div>`;
}

/* ══════════════════════════════════════════════
   LIQUID ≥ ₹5 CR — the same strategy, stock pool limited to names whose median daily turnover
   (close × volume) over the last 60 sessions was at least ₹5 Cr at each signal month (liq5.js).
══════════════════════════════════════════════ */
let LIQ_PERIOD = 3;
function renderLiquid() {
  const el = document.getElementById('liquid-container');
  if (!el) return;
  if (typeof LIQ5 === 'undefined') { el.innerHTML = '<div class="text-muted">liq5.js not loaded.</div>'; return; }
  const L5 = LIQ5, rows = mon(), n = rows.length;
  const byM = Object.fromEntries(L5.monthly.map(x => [x.trade_month, x.port_ret]));
  const ms = rows.map(x => x.trade_month), rf = rows.map(x => x.rf), mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const series = [[`MAQS ≥ ₹${L5.min_turnover_cr} Cr`, ms.map(m => byM[m])], ['MAQS (no screen)', rows.map(x => x.port_ret)],
                  ['Nifty 500', rows.map(x => x.bench_ret)], ...maList().map(k => [maName(k).replace('NSE Multi Asset ', 'MA '), maRets(k)])];
  if (series[0][1].some(v => v == null)) { el.innerHTML = '<div class="text-muted">liq5.js months do not match the main book — rebuild it.</div>'; return; }
  const periods = [['1 Year', 12], ['3 Years', 36], ['5 Years', 60], ['Since inception', n]];
  if (periods[LIQ_PERIOD][1] > n) LIQ_PERIOD = 3;
  const L = periods[LIQ_PERIOD][1], sl = a => a.slice(n - L), r_ = sl(rf), N500 = sl(series[2][1]);
  const M_ = series.map(([, xs]) => {
    const x = sl(xs), m = computeMetrics(x, N500, r_), c = captureOf(x, N500);
    return { ...m, cap: c, pos: x.filter(v => v > 0).length };
  });
  const S = v => `<td class="mono ${tone(v)}">${spct(v)}</td>`, Pc = v => `<td class="mono">${pct(v)}</td>`, N = v => `<td class="mono">${num(v)}</td>`;
  const row = (lab, f, note = '') => `<tr><td>${lab}</td>${M_.map((m, i) => i === 2 && note === 'rel' ? '<td class="text-muted">—</td>' : f(m)).join('')}</tr>`;
  const btn = (i, [lab, Lp]) => Lp > n
    ? `<button class="nav-btn" disabled style="font-size:.72rem;padding:.3rem .7rem;opacity:.45" title="Needs ${Lp} completed months; ${n} so far">${lab} (n/a)</button>`
    : `<button class="nav-btn${i === LIQ_PERIOD ? ' active' : ''}" style="font-size:.72rem;padding:.3rem .7rem" onclick="LIQ_PERIOD=${i};renderLiquid()">${lab}</button>`;
  const head = `<thead><tr><th>Metric</th>${series.map(([nm], i) => `<th${i ? '' : ' style="color:var(--cyan)"'}>${nm}</th>`).join('')}</tr></thead>`;

  // calendar and financial years
  const yr = m => m.slice(0, 4), fy = m => { const y = +m.slice(0, 4), mo = +m.slice(5, 7); return `FY${String((mo >= 4 ? y + 1 : y) % 100).padStart(2, '0')}`; };
  const yearTable = (key, title) => {
    const ks = [...new Set(ms.map(key))].reverse();
    return `<h4 style="margin:1.2rem 0 .4rem">${title}</h4><div style="overflow-x:auto"><table class="data-table"><thead><tr><th>${title.split(' ')[0]}</th>${
      series.map(([nm], i) => `<th${i ? '' : ' style="color:var(--cyan)"'}>${nm}</th>`).join('')}<th>≥ ₹${L5.min_turnover_cr} Cr vs Nifty 500</th></tr></thead><tbody>${
      ks.map(k => { const idx = ms.map((m, i) => key(m) === k ? i : -1).filter(i => i >= 0);
        const t = series.map(([, xs]) => idx.reduce((g, i) => g * (1 + xs[i]), 1) - 1);
        return `<tr><td>${k}${idx.length < 12 ? ` <span class="text-muted" style="font-size:.7rem">(${idx.length} mo)</span>` : ''}</td>${t.map((v, i) =>
          `<td class="mono ${tone(v)}"${i ? '' : ' style="font-weight:600"'}>${spct(v)}</td>`).join('')}<td class="mono ${tone(t[0] - t[2])}" style="font-weight:600">${spct(t[0] - t[2])}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  };

  // current book with daily turnover
  const book = L5.book, eq = book.filter(b => b.tier !== 'Bullion'), ew = eq.reduce((a, b) => a + b.weight, 0);
  const wtv = eq.reduce((a, b) => a + b.weight * b.tv60, 0) / ew;
  const days = (b, aum) => aum * b.weight / (0.10 * b.tv60);
  const cr = v => v == null ? '—' : v >= 100 ? v.toFixed(0) : v.toFixed(1);
  const bookRows = book.map((b, i) => `<tr><td class="text-muted">${i + 1}</td><td><b>${b.symbol}</b>${b.tier === 'Bullion' ? '' : capTag(b.symbol)}</td>
      <td class="mono">${pct(b.weight)}</td><td>${b.action}</td>
      <td class="mono" style="font-weight:600;color:${b.tv60 < L5.min_turnover_cr ? 'var(--rose)' : 'var(--cyan)'}">₹${cr(b.tv60)} Cr</td>
      <td class="mono">₹${cr(b.tv20)} Cr</td><td class="mono">₹${cr(b.tv_min60)} Cr</td>
      ${[10, 100, 500].map(a => { const d = days(b, a); return `<td class="mono ${d > 5 ? 'text-rose' : d > 1 ? '' : 'text-emerald'}">${d < 0.05 ? '<0.1' : d.toFixed(1)}</td>`; }).join('')}</tr>`).join('');

  el.innerHTML = `
    <div style="font-size:.82rem;line-height:1.55;margin:.2rem 0 .9rem">
      <b>What is different?</b> Same MAQS model, same gold 10% + silver 10% overlay, same weighting — but at every month-end a stock can
      only be picked if its <b>median daily turnover (price × shares traded on NSE) over the previous ${L5.lookback_sessions} sessions was at least
      ₹${L5.min_turnover_cr} Cr</b>. Uses only data available on that date (no look-ahead). Makes the book easier to trade with larger money.
    </div>
    <div style="display:flex;gap:.4rem;flex-wrap:wrap;margin:0 0 .6rem">${periods.map((p, i) => btn(i, p)).join('')}</div>
    <div class="text-muted" style="font-size:.75rem;margin-bottom:.5rem">${L} completed months, ${fmtMonth(ms[n - L])} – ${fmtMonth(ms[n - 1])} · beta, capture and information ratio are measured against Nifty 500</div>
    <div style="overflow-x:auto"><table class="data-table">${head}<tbody>
      ${row('Total return', m => S(m.total_return))}${row('CAGR', m => S(m.cagr))}${row('Volatility', m => Pc(m.vol))}
      ${row('Sharpe', m => N(m.sharpe))}${row('Sortino', m => N(m.sortino))}${row('Max drawdown', m => S(m.max_dd))}${row('Calmar', m => N(m.calmar))}
      ${row('Best month', m => S(m.best_month))}${row('Worst month', m => S(m.worst_month))}${row('Positive months', m => `<td class="mono">${m.pos}/${L}</td>`)}
      ${row('Beta vs Nifty 500', m => N(m.beta), 'rel')}${row('Information ratio', m => N(m.info_ratio), 'rel')}
      ${row('Upside capture', m => Pc(m.cap.up), 'rel')}${row('Downside capture', m => Pc(m.cap.down), 'rel')}${row('Capture ratio', m => N(m.cap.ratio), 'rel')}
    </tbody></table></div>
    ${yearTable(yr, 'Calendar year returns')}
    ${yearTable(fy, 'Financial year (Apr–Mar) returns')}
    <h4 style="margin:1.4rem 0 .4rem">Current book — signal ${fmtMonth(L5.signal)}, traded ${fmtMonth(L5.trade)} · ${book.length} holdings</h4>
    <div class="text-muted" style="font-size:.75rem;margin-bottom:.5rem">Daily turnover = NSE close × volume, ₹ crore, to ${L5.book[0].tv_asof} ·
      weighted typical turnover of the stocks ₹${wtv.toFixed(0)} Cr/day · "days to trade" assumes we take at most 10% of a normal day</div>
    <div style="overflow-x:auto"><table class="data-table"><thead><tr><th>#</th><th>Symbol</th><th>Weight</th><th>Action</th>
      <th title="Median of the last 60 sessions">Daily turnover (60d median)</th><th>20d median</th><th>Lowest day (60d)</th>
      <th>Days to trade @ ₹10 Cr</th><th>@ ₹100 Cr</th><th>@ ₹500 Cr</th></tr></thead><tbody>${bookRows}</tbody></table></div>`;
}

/* ══════════════════════════════════════════════
   BULLION ANALYTICS
══════════════════════════════════════════════ */
function renderBullion() {
  const g = M.bullion_bh.GOLDBEES, s = M.bullion_bh.SILVERBEES;
  const corr = M.corr_matrix;

  const kpis = [
    { label: 'Gold CAGR', value: pct(g.cagr, 1), color: '#f4b942', sub: `vol ${pct(g.vol, 1)}` },
    { label: 'Silver CAGR', value: pct(s.cagr, 1), color: '#9fb3c8', sub: `vol ${pct(s.vol, 1)}` },
    { label: 'Gold vs Equity', value: num(corr['Equity Strategy'].GOLDBEES), color: 'var(--cyan)', sub: 'correlation' },
    { label: 'Silver vs Equity', value: num(corr['Equity Strategy'].SILVERBEES), color: 'var(--cyan)', sub: 'correlation' },
    { label: 'Gold Max DD', value: pct(g.max_dd, 1), color: 'var(--rose)', sub: 'over the window' },
    { label: 'Silver Max DD', value: pct(s.max_dd, 1), color: 'var(--rose)', sub: 'over the window' }
  ];
  document.getElementById('bullionKpis').innerHTML = kpis.map(k => `
    <div class="kpi-card" style="--accent:${k.color}">
      <span class="kpi-label">${k.label}</span>
      <span class="kpi-value" style="color:${k.color}">${k.value}</span>
      <span class="kpi-delta">${k.sub}</span>
    </div>`).join('');

  const keys = Object.keys(corr);
  const cc = v => {
    const a = Math.min(Math.abs(v), 1);
    return v >= 0 ? `rgba(244,63,94,${0.06 + 0.5 * a})` : `rgba(16,185,129,${0.06 + 0.5 * a})`;
  };
  document.getElementById('correlation-container').innerHTML = `
    <table class="data-table">
      <thead><tr><th></th>${keys.map(k => `<th style="font-size:.65rem">${k}</th>`).join('')}</tr></thead>
      <tbody>${keys.map(a => `
        <tr><td style="font-size:.7rem">${a}</td>
          ${keys.map(b => {
            const v = corr[a][b];
            return `<td class="mono" style="background:${a === b ? 'transparent' : cc(v)};text-align:center">${num(v)}</td>`;
          }).join('')}
        </tr>`).join('')}</tbody>
    </table>
    <p class="card-sub" style="margin-top:.75rem;display:block;line-height:1.5">
      Gold and silver are effectively uncorrelated with the indices and mildly negatively
      correlated with the equity strategy itself — that is what lets a fixed sleeve cut
      drawdown without giving up much return. Green cells are negative correlation.
    </p>`;

  const bm = M.bullion_monthly;
  mkChart('bullionChart', 'bar', {
    labels: bm.months.map(fmtMonth),
    datasets: [
      { label: 'GOLDBEES', data: bm.gold_bh.map(v => v * 100), backgroundColor: '#f4b942cc', borderColor: '#f4b942' },
      { label: 'SILVERBEES', data: bm.silver_bh.map(v => v * 100), backgroundColor: '#9fb3c8cc', borderColor: '#9fb3c8' }
    ]
  }, {
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.parsed.y.toFixed(2)}%` } } },
    scales: { y: { ticks: { callback: v => v + '%' } } }
  });

  document.getElementById('crisisTable').innerHTML = `
    <thead><tr>
      <th>Month</th><th>Nifty 500</th><th>Equity Only</th><th>GOLDBEES</th><th>SILVERBEES</th>
      <th>Equity + Gold + Silver</th><th>Cushion</th>
    </tr></thead>
    <tbody>${M.crisis.map(c => `
      <tr>
        <td>${fmtMonth(c.month)}</td>
        <td class="mono text-rose">${pct(c.bench)}</td>
        <td class="mono ${tone(c.equity)}">${pct(c.equity)}</td>
        <td class="mono ${tone(c.gold)}">${pct(c.gold)}</td>
        <td class="mono ${tone(c.silver)}">${pct(c.silver)}</td>
        <td class="mono ${tone(c.overlay)}" style="font-weight:700">${pct(c.overlay)}</td>
        <td class="mono ${tone(c.overlay - c.equity)}">${spct(c.overlay - c.equity)}</td>
      </tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="7" class="text-muted" style="font-size:.68rem;padding-top:.6rem">
      The six worst months for the Nifty 500 over the window. "Cushion" compares the Nifty 500
      overlay book against the same book with no bullion. ETF returns here follow the engine's
      trade convention (buy at the month's open, sell at its close).
    </td></tr></tfoot>`;

  const fh = M.bullion_full_history;
  const rows = [
    ['GOLDBEES', M.bullion_bh.GOLDBEES, fh.GOLDBEES, '#f4b942'],
    ['SILVERBEES', M.bullion_bh.SILVERBEES, fh.SILVERBEES, '#9fb3c8'],
    ['50 / 50 Gold + Silver', M.bullion_bh.BULLION_5050, null, '#cbd5e1']
  ];
  document.getElementById('bullionTable').innerHTML = `
    <thead><tr>
      <th>Asset</th><th>CAGR</th><th>Volatility</th><th>Sharpe</th><th>Max DD</th>
      <th>Corr vs Nifty 500</th><th>Best Month</th><th>Worst Month</th>
      <th>Full History</th><th>Full-History CAGR</th>
    </tr></thead>
    <tbody>${rows.map(([name, b, f, col]) => `
      <tr>
        <td><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${col};margin-right:.5rem"></span>${name}</td>
        <td class="mono text-emerald">${pct(b.cagr)}</td>
        <td class="mono">${pct(b.vol)}</td>
        <td class="mono text-cyan">${num(b.sharpe)}</td>
        <td class="mono text-rose">${pct(b.max_dd)}</td>
        <td class="mono">${num(b.corr_bench)}</td>
        <td class="mono text-emerald">${pct(b.best_month)}</td>
        <td class="mono text-rose">${pct(b.worst_month)}</td>
        <td class="mono text-muted">${f ? `${fmtMonth(f.start)} – ${fmtMonth(f.end)}` : '—'}</td>
        <td class="mono">${f ? pct(f.cagr) : '—'}</td>
      </tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="10" class="text-muted" style="font-size:.68rem;padding-top:.6rem">
      Every column left of "Full History" covers the ${M.meta.window.months}-month backtest window
      (${fmtMonth(M.meta.window.first)} – ${fmtMonth(M.meta.window.last)}) on a buy-and-hold basis, so it is
      directly comparable with the strategy runs. "Full History" is the ETF's entire price record —
      GOLDBEES back to ${fmtMonth(fh.GOLDBEES.start)}, SILVERBEES only to ${fmtMonth(fh.SILVERBEES.start)},
      which is what bounds the backtest window.
    </td></tr></tfoot>`;
}

/* ══════════════════════════════════════════════
   CHURNING ANALYSIS
   ──────────────────────────────────────────────
   How long the book actually holds a name, and what that means for the tax
   period it falls in.

   Everything here is derived from MONTHLY_HOLDINGS — the engine's own book for
   each trade month — rather than from trade counts. A position is HELD in every
   month it appears in, so "how many stocks does this portfolio hold" is answered
   by reading the chronological holding state, not by dividing trades by months.

   A SPELL is one continuous holding: the same symbol appearing in consecutive
   trade months. The same name leaving and returning later is two spells, which
   is also how the tax period treats it — the clock restarts on re-entry.

   The engine buys at the OPEN of a trade month and sells at the CLOSE of the
   last month it holds, so a spell's holding period runs from the first day of
   its first month to the last day of its last, and the shortest possible spell
   is one month rather than zero days.

   GOLDBEES and SILVERBEES are excluded throughout. They are a fixed-weight
   sleeve rebalanced monthly, never churned, and an ETF is not taxed on the
   equity holding period this tab is about — leaving them in would inflate every
   long-term figure with two positions that are held by construction.
══════════════════════════════════════════════ */

/* Indian listed equity: long-term is a holding of MORE than 12 months.
   Selectable because the rule is a policy input, not a property of the book —
   and because a manager comparing against a different regime (or against the
   pre-2018 36-month rule that still applies to unlisted names) should be able
   to see the same portfolio under it. */
const LT_RULES = [
  { days: 365,  label: '12 Months', note: 'Indian listed equity — long-term is a holding of more than 12 months' },
  { days: 730,  label: '24 Months', note: 'A 24-month rule, for comparison against other asset classes' },
  { days: 1095, label: '36 Months', note: 'The 36-month rule that applies to unlisted and debt instruments' }
];

const MONTH_MS = 86400000;
const mIdx = m => { const [y, n] = m.split('-').map(Number); return y * 12 + (n - 1); };
const mStart = m => { const [y, n] = m.split('-').map(Number); return Date.UTC(y, n - 1, 1); };
const mEnd = m => { const [y, n] = m.split('-').map(Number); return Date.UTC(y, n, 0); };
/* Inclusive calendar days from the first day of `a` to the last day of `b`. */
const spanDays = (a, b) => Math.round((mEnd(b) - mStart(a)) / MONTH_MS) + 1;

const _churnCache = {};

/* Walk the monthly books once and return every spell plus the per-month state.
   Cached per run: the books never change within a page load, and a universe as
   wide as All Indices carries thousands of spells. */
function churnData(u = state.universe, v = state.variant) {
  const key = `${u}_${v}`;
  if (_churnCache[key]) return _churnCache[key];
  if (typeof MONTHLY_HOLDINGS === 'undefined' || !MONTHLY_HOLDINGS[key]) return null;

  const books = MONTHLY_HOLDINGS[key];
  const months = Object.keys(books).sort();
  if (!months.length) return null;
  const last = months[months.length - 1];

  // symbol -> the spell currently open for it, if any
  const open = new Map();
  const spells = [];
  const byMonth = [];

  months.forEach((m, i) => {
    const here = new Set();
    for (const h of books[m]) {
      if (h.m) continue;                       // bullion sleeve — never churned
      const sym = h.s;
      here.add(sym);
      const cur = open.get(sym);
      // A gap of even one month ends the spell: the position was sold and the
      // holding period restarts when it is bought back.
      if (cur && mIdx(m) === mIdx(cur.endMonth) + 1) {
        cur.endMonth = m;
        cur.months += 1;
        cur.contrib += (h.c || 0);
      } else {
        const s = { sym, startMonth: m, endMonth: m, months: 1, contrib: h.c || 0, startIdx: i };
        spells.push(s);
        open.set(sym, s);
      }
    }
    // Anything open that is absent this month was exited at the previous close.
    for (const [sym, s] of open) {
      if (!here.has(sym) && mIdx(s.endMonth) < mIdx(m)) open.delete(sym);
    }
    byMonth.push({ month: m, held: here.size });
  });

  // A spell still in the final book has not been sold: its holding period is
  // only what has elapsed so far, and it is NOT an exit. Counting open
  // positions as exits would understate every holding period in the book.
  spells.forEach(s => {
    s.openNow = s.endMonth === last;
    s.days = spanDays(s.startMonth, s.endMonth);
  });

  // Per-month entries / exits, and the point-in-time long/short split.
  // The split is deliberately measured on AGE SO FAR, not on how the spell
  // eventually ended: at any month in the past, only the elapsed holding period
  // was knowable. Classifying a 2022 holding by a 2024 exit would be hindsight.
  const spellsByStartIdx = new Map();
  spells.forEach(s => {
    if (!spellsByStartIdx.has(s.startIdx)) spellsByStartIdx.set(s.startIdx, []);
    spellsByStartIdx.get(s.startIdx).push(s);
  });

  // A closed spell exits at the CLOSE of its final month, so it is booked
  // against that month rather than the one it is first absent from.
  const exitsIn = new Map();
  spells.filter(s => !s.openNow).forEach(s =>
    exitsIn.set(s.endMonth, (exitsIn.get(s.endMonth) || 0) + 1));

  byMonth.forEach((row, i) => {
    row.entered = (spellsByStartIdx.get(i) || []).length;
    row.exited = exitsIn.get(row.month) || 0;
    row.lt = 0; row.st = 0;
  });

  // Age each live position as of each month it was held in.
  spells.forEach(s => {
    for (let i = s.startIdx; i < s.startIdx + s.months; i++) {
      const row = byMonth[i];
      if (!row) continue;
      if (spanDays(s.startMonth, row.month) > state.ltDays) row.lt += 1;
      else row.st += 1;
    }
  });

  const out = { key, months, last, spells, byMonth };
  _churnCache[key] = out;
  return out;
}

/* The LT threshold changes the classification but not the spells, so only the
   age-dependent parts are recomputed. Simplest correct move: drop the cache. */
function setChurnRule(days) {
  state.ltDays = days;
  Object.keys(_churnCache).forEach(k => delete _churnCache[k]);
  renderChurning();
}
window.setChurnRule = setChurnRule;

const cpct = (v, d = 2) => v == null || isNaN(v) ? '—' : (v >= 0 ? '+' : '') + Number(v).toFixed(d) + '%';
const days2mo = d => d / 30.4375;

function renderChurning() {
  const d = churnData();
  const rule = LT_RULES.find(r => r.days === state.ltDays) || LT_RULES[0];

  document.getElementById('churn-rule-tabs').innerHTML = LT_RULES.map(r =>
    `<button class="layer-tab-btn ${r.days === state.ltDays ? 'active' : ''}"
       onclick="setChurnRule(${r.days})">${r.label}</button>`).join('');
  document.getElementById('churn-rule-sub').textContent =
    `${rule.note}. A position held longer than ${rule.days} days is long-term; anything sold sooner is short-term.`;

  // No books for this universe/sleeve — say so rather than render empty tiles.
  if (!d || !d.spells.length) {
    document.getElementById('churnKpis').innerHTML =
      `<div class="kpi-card" style="--accent:var(--slate);grid-column:1/-1">
         <span class="kpi-label">Churning Analysis</span>
         <span class="kpi-value" style="color:var(--slate)">N/A</span>
         <span class="kpi-delta">No monthly books are published for
           ${UNIV_LABEL[state.universe] || state.universe} · ${VARIANTS[state.variant]?.label || state.variant}.</span>
       </div>`;
    ['churnSplitTable', 'churnTopTable', 'churnMonthTable'].forEach(id => {
      const el = document.getElementById(id); if (el) el.innerHTML = '';
    });
    ['churnHeldChart', 'churnDistChart', 'churnFlowChart'].forEach(id => {
      if (charts[id]) { charts[id].destroy(); delete charts[id]; }
    });
    return;
  }

  const rows = d.byMonth;
  const closed = d.spells.filter(s => !s.openNow);
  const openNow = d.spells.filter(s => s.openNow);
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;

  const avgHeld = mean(rows.map(r => r.held));
  const avgEntered = mean(rows.map(r => r.entered));
  // Turnover as the book's own one-way rate: names replaced per month against
  // names held. Exits rather than entries, so the in-progress month (which has
  // entries but no exits yet) cannot inflate it.
  const avgExited = mean(rows.slice(0, -1).map(r => r.exited));
  const turnover = avgHeld ? avgExited / avgHeld : null;

  const isLT = s => s.days > state.ltDays;
  const ltClosed = closed.filter(isLT), stClosed = closed.filter(s => !isLT(s));
  const uniq = arr => new Set(arr.map(s => s.sym)).size;

  const liveNote = (M.live && d.last === M.live.month)
    ? ` The final month (${fmtMonth(d.last)}) is the live book and is still open, so its positions count as held but not as exits.`
    : '';

  document.getElementById('churnKpis').innerHTML = [
    { label: 'Avg Stocks Held', value: num(avgHeld, 1), color: 'var(--cyan)',
      sub: `across ${rows.length} months, from the book itself` },
    { label: 'Avg Holding Period', value: closed.length ? `${Math.round(mean(closed.map(s => s.days)))} d` : 'N/A',
      color: 'var(--gold)',
      sub: closed.length ? `${num(days2mo(mean(closed.map(s => s.days))), 1)} months per closed position` : 'no closed positions yet' },
    { label: 'Unique Stocks Traded', value: uniq(d.spells), color: 'var(--violet)',
      sub: `${d.spells.length} separate holdings` },
    // Position entries and exits, NOT transaction counts: the book rebalances
    // every holding every month, so counting trades would measure the
    // rebalance schedule rather than the churn.
    { label: 'Positions Opened / Closed', value: `${d.spells.length} / ${closed.length}`,
      color: 'var(--slate)',
      sub: `${openNow.length} still open at ${fmtMonth(d.last)}` },
    { label: 'Monthly Turnover', value: turnover == null ? 'N/A' : pct(turnover, 1),
      color: 'var(--rose)',
      sub: turnover == null ? '—' : `${pct(turnover * 12, 0)} a year, one-way` },
    { label: 'Long-Term Exits', value: closed.length ? pct(ltClosed.length / closed.length, 1) : 'N/A',
      color: ltClosed.length >= stClosed.length ? 'var(--emerald)' : 'var(--rose)',
      sub: `${ltClosed.length} of ${closed.length} sales held past ${rule.label.toLowerCase()}` }
  ].map(k => `
    <div class="kpi-card" style="--accent:${k.color}">
      <span class="kpi-label">${k.label}</span>
      <span class="kpi-value" style="color:${k.color}">${k.value}</span>
      <span class="kpi-delta">${k.sub}</span>
    </div>`).join('');

  /* ── THE LONG/SHORT COMPARISON ─────────────── */
  document.getElementById('churn-split-title').textContent =
    `Long-Term vs Short-Term — ${VARIANTS[state.variant].label}`;
  document.getElementById('churn-split-sub').innerHTML =
    `${UNIV_LABEL[state.universe]} · ${fmtMonth(d.months[0])} – ${fmtMonth(d.last)} · equity positions only, bullion excluded. ` +
    `<strong>Avg Stocks Held</strong> is measured point-in-time — each month a position counts as long-term once it has ` +
    `<em>already</em> been held past ${rule.days} days — so no row uses knowledge of how the position was eventually sold. ` +
    `Every other row describes closed positions, classified by the period they actually achieved.${liveNote}`;

  const avgLT = mean(rows.map(r => r.lt)), avgST = mean(rows.map(r => r.st));
  const contribOf = arr => arr.reduce((a, s) => a + s.contrib, 0);
  const splitRow = (label, lt, st, cls = '') => `
    <tr><td>${label}</td>
      <td class="mono ${cls}" style="font-weight:600">${lt}</td>
      <td class="mono ${cls}">${st}</td></tr>`;

  document.getElementById('churnSplitTable').innerHTML = `
    <thead><tr><th>Metric</th><th class="text-emerald">Long-Term</th><th class="text-rose">Short-Term</th></tr></thead>
    <tbody>
      ${splitRow('Avg stocks held', num(avgLT, 1), num(avgST, 1))}
      ${splitRow('Avg holding period',
        ltClosed.length ? `${Math.round(mean(ltClosed.map(s => s.days)))} d` : 'N/A',
        stClosed.length ? `${Math.round(mean(stClosed.map(s => s.days)))} d` : 'N/A')}
      ${splitRow('Stock exits', ltClosed.length, stClosed.length)}
      ${splitRow('% of exits',
        closed.length ? pct(ltClosed.length / closed.length, 1) : 'N/A',
        closed.length ? pct(stClosed.length / closed.length, 1) : 'N/A')}
      ${splitRow('% of holdings (point in time)',
        avgHeld ? pct(avgLT / avgHeld, 1) : 'N/A',
        avgHeld ? pct(avgST / avgHeld, 1) : 'N/A')}
      ${splitRow('Unique stocks', uniq(ltClosed), uniq(stClosed))}
      ${splitRow('Portfolio contribution', cpct(contribOf(ltClosed)), cpct(contribOf(stClosed)))}
    </tbody>
    <tfoot><tr><td colspan="3" class="text-muted" style="font-size:.7rem;line-height:1.5">
      Contribution is the engine's own booked P&amp;L for those positions, as a share of capital, summed over every
      month each was held. It is not the portfolio return: the two columns exclude the ${openNow.length}
      position${openNow.length === 1 ? '' : 's'} still open and the bullion sleeve.
    </td></tr></tfoot>`;

  /* ── A. STOCKS HELD OVER TIME ──────────────── */
  const labels = rows.map(r => fmtMonth(r.month));
  // Stacked on y, so the two bands sum to the month's total holding count and
  // the top of the stack IS "stocks held". A separate total line would be
  // redundant — and on a stacked scale Chart.js would stack that too, drawing
  // it at twice the real figure.
  mkChart('churnHeldChart', 'line', {
    labels,
    datasets: [
      { label: 'Short-term', data: rows.map(r => r.st),
        borderColor: '#f43f5e', backgroundColor: '#f43f5e55', borderWidth: 2, tension: 0.25, fill: true },
      { label: `Long-term (held past ${rule.label.toLowerCase()})`, data: rows.map(r => r.lt),
        borderColor: '#10b981', backgroundColor: '#10b98155', borderWidth: 2, tension: 0.25, fill: true }
    ]
  }, {
    scales: {
      x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } },
      y: { stacked: true, beginAtZero: true, title: { display: true, text: 'Stocks held' } }
    }
  });
  document.getElementById('churn-held-sub').textContent =
    `Positions in the book each month — ${num(avgHeld, 1)} on average, ranging ` +
    `${Math.min(...rows.map(r => r.held))} to ${Math.max(...rows.map(r => r.held))}.`;

  /* ── C. HOLDING PERIOD DISTRIBUTION ────────── */
  // Buckets are whole months because the book is monthly; each is split by the
  // threshold so the long/short boundary is visible rather than described.
  const BUCKETS = [[1, 1], [2, 3], [4, 6], [7, 9], [10, 12], [13, 18], [19, 24], [25, Infinity]];
  const bLabel = ([a, b]) => b === Infinity ? '25+ mo' : (a === b ? `${a} mo` : `${a}–${b} mo`);
  const bucketOf = s => BUCKETS.findIndex(([a, b]) => s.months >= a && s.months <= b);
  const ltBars = BUCKETS.map(() => 0), stBars = BUCKETS.map(() => 0);
  closed.forEach(s => {
    const i = bucketOf(s);
    if (i < 0) return;
    (isLT(s) ? ltBars : stBars)[i] += 1;
  });
  mkChart('churnDistChart', 'bar', {
    labels: BUCKETS.map(bLabel),
    datasets: [
      { label: 'Short-term', data: stBars, backgroundColor: '#f43f5e', borderWidth: 0 },
      { label: 'Long-term', data: ltBars, backgroundColor: '#10b981', borderWidth: 0 }
    ]
  }, {
    scales: {
      x: { stacked: true, grid: { display: false } },
      y: { stacked: true, beginAtZero: true, title: { display: true, text: 'Closed positions' } }
    }
  });
  document.getElementById('churn-dist-sub').textContent =
    `${closed.length} closed position${closed.length === 1 ? '' : 's'} by how long each was held. ` +
    `The colour change is the ${rule.label.toLowerCase()} boundary — a bucket can carry both where a ` +
    `month-count straddles ${rule.days} days.`;

  /* ── B. ENTRIES AND EXITS ──────────────────── */
  mkChart('churnFlowChart', 'bar', {
    labels,
    datasets: [
      { label: 'Entered', data: rows.map(r => r.entered), backgroundColor: '#10b981', borderColor: '#10b981', borderWidth: 1 },
      { label: 'Exited', data: rows.map(r => -r.exited), backgroundColor: '#f43f5e', borderColor: '#f43f5e', borderWidth: 1 }
    ]
  }, {
    scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } }, y: { beginAtZero: true } },
    plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${Math.abs(c.parsed.y)}` } } }
  });

  /* ── MOST CHURNED NAMES ────────────────────── */
  const bySym = new Map();
  d.spells.forEach(s => {
    const e = bySym.get(s.sym) || { sym: s.sym, spells: 0, months: 0, lt: 0, st: 0, contrib: 0, open: 0 };
    e.spells += 1; e.months += s.months; e.contrib += s.contrib;
    if (s.openNow) e.open += 1; else if (isLT(s)) e.lt += 1; else e.st += 1;
    bySym.set(s.sym, e);
  });
  const top = [...bySym.values()]
    .sort((a, b) => b.spells - a.spells || b.months - a.months)
    .slice(0, 25);
  document.getElementById('churnTopTable').innerHTML = `
    <thead><tr><th>Stock</th><th>Entries</th><th>Months Held</th><th>Avg Spell</th>
      <th class="text-emerald">LT</th><th class="text-rose">ST</th><th>Contribution</th></tr></thead>
    <tbody>${top.map(e => `
      <tr><td style="font-weight:600">${e.sym}${capTag(e.sym)}</td>
        <td class="mono">${e.spells}</td>
        <td class="mono">${e.months}</td>
        <td class="mono">${num(e.months / e.spells, 1)} mo</td>
        <td class="mono text-emerald">${e.lt}</td>
        <td class="mono text-rose">${e.st}</td>
        <td class="mono ${tone(e.contrib)}">${cpct(e.contrib)}</td></tr>`).join('')}
    </tbody>`;

  /* ── MONTHLY DETAIL ────────────────────────── */
  document.getElementById('churnMonthTable').innerHTML = `
    <thead><tr><th>Month</th><th>Stocks Held</th>
      <th class="text-emerald">Long-Term</th><th class="text-rose">Short-Term</th>
      <th class="text-emerald">Entered</th><th class="text-rose">Exited</th>
      <th>Turnover</th></tr></thead>
    <tbody>${[...rows].reverse().map(r => `
      <tr><td>${fmtMonth(r.month)}${r.month === d.last && M.live && d.last === M.live.month
        ? ' <span class="text-muted" style="font-size:.7rem">live</span>' : ''}</td>
        <td class="mono" style="font-weight:600">${r.held}</td>
        <td class="mono text-emerald">${r.lt}</td>
        <td class="mono text-rose">${r.st}</td>
        <td class="mono text-emerald">${r.entered}</td>
        <td class="mono text-rose">${r.exited}</td>
        <td class="mono">${r.held ? pct(r.exited / r.held, 1) : '—'}</td></tr>`).join('')}
    </tbody>`;
}

/* ══════════════════════════════════════════════
   LIVE PORTFOLIO
══════════════════════════════════════════════ */
function renderPortfolio() {
  const b = book();
  const equityW = 1 - b.metal_weight;
  const topSector = b.sectors.find(s => !s[0].startsWith('Bullion'));
  const nMetals = b.holdings.filter(h => h.is_metal).length;

  const kpis = [
    { label: 'Portfolio Month', value: fmtMonth(b.portfolio_month + '-01'), color: 'var(--cyan)', sub: 'signal month' },
    { label: 'Positions', value: b.n_positions, color: 'var(--cyan)', sub: `${b.n_positions - nMetals} stocks + ${nMetals} ETFs` },
    { label: 'Ex-Ante Beta', value: num(b.exante_beta), color: 'var(--gold)', sub: 'at formation' },
    { label: 'Bullion Weight', value: pct(b.metal_weight, 0), color: '#f4b942', sub: '10% gold + 10% silver' },
    { label: 'Equity Weight', value: pct(equityW, 0), color: 'var(--emerald)', sub: 'stock sleeve' },
    { label: 'Top Sector', value: pct(topSector[1], 1), color: 'var(--emerald)', sub: topSector[0] }
  ];
  document.getElementById('portKpis').innerHTML = kpis.map(k => `
    <div class="kpi-card" style="--accent:${k.color}">
      <span class="kpi-label">${k.label}</span>
      <span class="kpi-value" style="color:${k.color}">${k.value}</span>
      <span class="kpi-delta">${k.sub}</span>
    </div>`).join('');

  const heldIn = M.live ? fmtMonth(M.live.month) : 'the following month';
  document.getElementById('book-sub').textContent =
    `${UNIV_LABEL[state.universe]} — Equity + Gold + Silver book formed on the ${fmtMonth(b.portfolio_month + '-01')} close and held through ${heldIn}.`;

  renderHoldings();
  renderSectorPie('portSector');
}

/* Prices for the live book come from the same month's PM snapshot, so the tab can
   size real quantities instead of showing a weight times an amount. */
function liveBookRows() {
  const b = book();
  const key = `${state.universe}_goldsilver`;
  const month = M.live ? M.live.month : null;
  const snap = (typeof MONTHLY_HOLDINGS !== 'undefined' && month && MONTHLY_HOLDINGS[key]?.[month]) || [];
  const byS = {};
  snap.forEach(h => { byS[h.s] = h; });
  return b.holdings.map(h => {
    const s = byS[h.symbol] || {};
    // p = entry price for the live month (its open); x = latest traded price.
    return { ...h, s: h.symbol, w: h.weight * 100, p: s.p ?? null, x: s.x ?? null, r: s.r ?? null };
  });
}

function renderHoldings() {
  const rows = liveBookRows();
  const amt = +document.getElementById('pinv-amt').value || 0;
  document.getElementById('holdingsBody').innerHTML = rows.map((h, i) => `
    <tr${h.is_metal ? ' style="background:rgba(244,185,66,.08)"' : ''}>
      <td class="mono text-muted">${h.rank}</td>
      <td class="mono" style="font-weight:600;color:${h.is_metal ? '#f4b942' : 'var(--cyan)'}">${h.symbol}${capTag(h.symbol)}</td>
      <td class="text-muted" style="font-size:.7rem">${h.sector}</td>
      <td class="mono text-muted">${pct(h.weight, 2)}</td>
      <td class="mono" id="pw${i}">—</td>
      <td class="mono ${h.beta < 0 ? 'text-emerald' : ''}">${num(h.beta)}</td>
      <td class="mono ${h.r == null ? 'text-muted' : (h.r >= 0 ? 'text-emerald' : 'text-rose')}">${h.r == null ? '—' : (h.r >= 0 ? '+' : '') + h.r.toFixed(2) + '%'}</td>
      <td class="mono" id="pc${i}">—</td>
      <td class="mono">${h.p != null ? money(h.p) : '—'}</td>
      <td class="mono text-cyan">${h.x != null ? money(h.x) : '—'}</td>
      <td class="mono text-cyan" id="pq${i}" style="font-weight:700">—</td>
      <td class="mono text-emerald" id="pa${i}">—</td>
    </tr>`).join('');
  paintSizing(rows, amt, PORT_IDS);
}

function recalcPortInvest() { renderHoldings(); }
window.recalcPortInvest = recalcPortInvest;

function renderSectorPie(canvasId) {
  const b = book();
  const top = b.sectors.slice(0, 10);
  const rest = b.sectors.slice(10).reduce((a, s) => a + s[1], 0);
  const labels = top.map(s => s[0]).concat(rest > 0.0001 ? ['Other'] : []);
  const values = top.map(s => +(s[1] * 100).toFixed(2)).concat(rest > 0.0001 ? [+(rest * 100).toFixed(2)] : []);
  const palette = ['#22d3ee', '#10b981', '#f59e0b', '#f4b942', '#9fb3c8', '#8b5cf6',
                   '#ec4899', '#14b8a6', '#eab308', '#64748b', '#475569'];
  const colors = labels.map((l, i) =>
    l === 'Bullion - Gold ETF' ? '#f4b942' :
    l === 'Bullion - Silver ETF' ? '#9fb3c8' : palette[i % palette.length]);

  mkChart(canvasId, 'doughnut', {
    labels,
    datasets: [{ data: values, backgroundColor: colors, borderWidth: 0 }]
  }, {
    cutout: '58%',
    interaction: { mode: 'nearest', intersect: true },
    plugins: {
      legend: { position: 'right', labels: { boxWidth: 8, font: { size: 9 } } },
      tooltip: { callbacks: { label: c => `${c.label}: ${c.parsed.toFixed(1)}%` } }
    },
    scales: {}
  });
}

/* ══════════════════════════════════════════════
   INIT
══════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  const savedTheme = localStorage.getItem('som-theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);
  Chart.defaults.color = savedTheme === 'light' ? '#475569' : '#94a3b8';
  Chart.defaults.font.family = "'Inter', sans-serif";

  if (window.particlesJS) {
    particlesJS('particles-js', {
      particles: {
        number: { value: 25, density: { enable: true, value_area: 900 } },
        color: { value: ['#22d3ee', '#f4b942'] },
        shape: { type: 'circle' },
        opacity: { value: 0.12, random: true },
        size: { value: 1.5, random: true },
        line_linked: { enable: true, distance: 160, color: '#22d3ee', opacity: 0.06, width: 1 },
        move: { enable: true, speed: 0.4, random: true, out_mode: 'out' }
      },
      interactivity: { events: { onhover: { enable: true, mode: 'grab' } } },
      retina_detect: true
    });
  }

  renderSizingBar();
  renderHeader();
  renderTab('overview');
});
