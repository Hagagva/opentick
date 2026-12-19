/*
 * OpenTick, built by @RitOnchain (https://x.com/RitOnchain).
 *
 * The browser engine: a JavaScript port of the Rattle crates (series, indicators,
 * geometry, dom, engine, replay, adapters) and of the server's API. The terminal uses it
 * when no OpenTick server is reachable, which is how the GitHub Pages demo runs.
 * Money math uses BigInt where the Rattle engine uses i128, so balances match to the cent.
 */
(function (root) {
  'use strict';

  const SCALE = 1000000;
  const INITIAL_EQUITY_MICRO = 100000000000;
  const FEE_BPS = 4;
  const LEVERAGE = 10;
  const HISTORY_LIMIT = 500;
  const TF_SECS = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800 };

  // ---------- series ----------
  function resample(src, step) {
    const out = [];
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      const bucket = Math.floor(c.t / step) * step;
      const last = out[out.length - 1];
      if (last && last.t === bucket) {
        if (c.h > last.h) last.h = c.h;
        if (c.l < last.l) last.l = c.l;
        last.c = c.c;
        last.v += c.v;
      } else {
        out.push({ t: bucket, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v });
      }
    }
    return out;
  }

  function findBarIndex(bars, t) {
    let lo = 0, hi = bars.length;
    if (hi === 0) return -1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].t <= t) lo = mid + 1; else hi = mid;
    }
    return lo - 1;
  }

  function ingestTick(bars, step, tSec, price, vol) {
    const bucket = Math.floor(tSec / step) * step;
    const n = bars.length;
    if (n > 0) {
      const last = bars[n - 1];
      if (bucket < last.t) return;
      if (last.t === bucket) {
        if (price > last.h) last.h = price;
        if (price < last.l) last.l = price;
        last.c = price;
        last.v += vol;
        return;
      }
      const open = last.c;
      bars.push({ t: bucket, o: open, h: Math.max(open, price), l: Math.min(open, price), c: price, v: vol });
      return;
    }
    bars.push({ t: bucket, o: price, h: price, l: price, c: price, v: vol });
  }

  // ---------- indicators ----------
  const P = (t, v) => ({ t, v });
  function sma(c, p) {
    const n = c.length, out = [];
    if (p <= 0 || n < p) return out;
    let s = 0, i = 0;
    for (; i < p; i++) s += c[i].c;
    out.push(P(c[p - 1].t, s / p));
    for (; i < n; i++) { s += c[i].c - c[i - p].c; out.push(P(c[i].t, s / p)); }
    return out;
  }
  function ema(c, p) {
    const n = c.length, out = [];
    if (p <= 0 || n < p) return out;
    let s = 0, i = 0;
    for (; i < p; i++) s += c[i].c;
    const k = 2 / (p + 1);
    let prev = s / p;
    out.push(P(c[p - 1].t, prev));
    for (; i < n; i++) { prev = (c[i].c - prev) * k + prev; out.push(P(c[i].t, prev)); }
    return out;
  }
  function rsiValue(g, l) { return l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l); }
  function rsi(c, p) {
    const n = c.length, out = [];
    if (p <= 0 || n <= p) return out;
    let gs = 0, ls = 0, i = 1;
    for (; i <= p; i++) { const d = c[i].c - c[i - 1].c; if (d > 0) gs += d; else ls -= d; }
    let ag = gs / p, al = ls / p;
    out.push(P(c[p].t, rsiValue(ag, al)));
    for (; i < n; i++) {
      const d = c[i].c - c[i - 1].c;
      ag = (ag * (p - 1) + (d > 0 ? d : 0)) / p;
      al = (al * (p - 1) + (d < 0 ? -d : 0)) / p;
      out.push(P(c[i].t, rsiValue(ag, al)));
    }
    return out;
  }
  function macd(c, f, s, sig) {
    const res = { macd: [], signal: [], hist: [] };
    if (f <= 0 || s <= f || sig <= 0) return res;
    const fast = ema(c, f), slow = ema(c, s), off = s - f;
    for (let i = 0; i < slow.length && i + off < fast.length; i++) res.macd.push(P(slow[i].t, fast[i + off].v - slow[i].v));
    const m = res.macd;
    if (m.length >= sig) {
      let sum = 0, j = 0;
      for (; j < sig; j++) sum += m[j].v;
      const k = 2 / (sig + 1);
      let prev = sum / sig;
      res.signal.push(P(m[sig - 1].t, prev));
      res.hist.push(P(m[sig - 1].t, m[sig - 1].v - prev));
      for (; j < m.length; j++) {
        prev = (m[j].v - prev) * k + prev;
        res.signal.push(P(m[j].t, prev));
        res.hist.push(P(m[j].t, m[j].v - prev));
      }
    }
    return res;
  }
  function bollinger(c, p, k) {
    const n = c.length, r = { upper: [], middle: [], lower: [] };
    if (p <= 0 || n < p) return r;
    for (let i = p - 1; i < n; i++) {
      let s = 0;
      for (let j = 0; j < p; j++) s += c[i - j].c;
      const mean = s / p;
      let vs = 0;
      for (let j = 0; j < p; j++) { const d = c[i - j].c - mean; vs += d * d; }
      const sd = Math.sqrt(vs / p), t = c[i].t;
      r.middle.push(P(t, mean)); r.upper.push(P(t, mean + k * sd)); r.lower.push(P(t, mean - k * sd));
    }
    return r;
  }
  function trueRange(c, pc) {
    const a = c.h - c.l, b = Math.abs(c.h - pc), d = Math.abs(c.l - pc);
    return a >= b && a >= d ? a : (b >= d ? b : d);
  }
  function atr(c, p) {
    const n = c.length, out = [];
    if (p <= 0 || n <= p) return out;
    let s = 0, i = 1;
    for (; i <= p; i++) s += trueRange(c[i], c[i - 1].c);
    let prev = s / p;
    out.push(P(c[p].t, prev));
    for (; i < n; i++) { prev = (prev * (p - 1) + trueRange(c[i], c[i - 1].c)) / p; out.push(P(c[i].t, prev)); }
    return out;
  }
  function stochastic(c, kp, dp) {
    const n = c.length, r = { k: [], d: [] };
    if (kp <= 0 || dp <= 0 || n < kp) return r;
    for (let i = kp - 1; i < n; i++) {
      let hi = c[i].h, lo = c[i].l;
      for (let j = 1; j < kp; j++) { const x = c[i - j]; if (x.h > hi) hi = x.h; if (x.l < lo) lo = x.l; }
      const span = hi - lo;
      r.k.push(P(c[i].t, span <= 1e-12 ? 50 : ((c[i].c - lo) / span) * 100));
    }
    if (r.k.length >= dp) {
      let s = 0, m = 0;
      for (; m < dp; m++) s += r.k[m].v;
      r.d.push(P(r.k[dp - 1].t, s / dp));
      for (; m < r.k.length; m++) { s += r.k[m].v - r.k[m - dp].v; r.d.push(P(r.k[m].t, s / dp)); }
    }
    return r;
  }
  function vwap(c, session) {
    const out = [];
    let pv = 0, vol = 0, sess = 0;
    for (let i = 0; i < c.length; i++) {
      const x = c[i];
      if (session > 0) {
        const s = Math.floor(x.t / session);
        if (i === 0 || s !== sess) { pv = 0; vol = 0; sess = s; }
      }
      const typ = (x.h + x.l + x.c) / 3;
      pv += typ * x.v; vol += x.v;
      out.push(P(x.t, vol > 0 ? pv / vol : typ));
    }
    return out;
  }

  // ---------- money ----------
  const big = BigInt;
  const notional = (price, qty) => Number((big(price) * big(qty)) / big(SCALE));
  const pnlMicro = (side, entry, mark, qty) => Number((big(side === 'LONG' ? mark - entry : entry - mark) * big(qty)) / big(SCALE));
  const feeMicro = (n) => Number((big(n) * big(FEE_BPS)) / 10000n);
  const toMicro = (v) => Math.round(v * SCALE);
  const fromMicro = (v) => v / SCALE;

  const ERR = {
    InvalidQuantity: 'Quantity must be greater than zero',
    InvalidPrice: 'Price, stop loss or take profit is on the wrong side of the market',
    InsufficientMargin: 'Not enough free margin',
    OrderNotFound: 'Order not found',
    PositionNotFound: 'Position not found',
    NoMarketPrice: 'No market price yet for this symbol',
  };
  class EngineError extends Error {}

  function protectiveOk(side, ref, sl, tp) {
    if (sl < 0 || tp < 0) return false;
    return side === 'LONG' ? (sl === 0 || sl < ref) && (tp === 0 || tp > ref)
                           : (sl === 0 || sl > ref) && (tp === 0 || tp < ref);
  }
  const limitReached = (side, lim, p) => side === 'LONG' ? p <= lim : p >= lim;
  const stopReached = (side, stop, p) => side === 'LONG' ? p >= stop : p <= stop;
  const pushBounded = (list, x) => { if (list.length >= HISTORY_LIMIT) list.shift(); list.push(x); };

  class PaperEngine {
    constructor() { this.lastPrices = new Map(); this.nextId = 1; this.reset(); }
    reset() {
      this.balance = INITIAL_EQUITY_MICRO; this.realized = 0; this.fees = 0;
      this.orders = []; this.positions = []; this.fills = []; this.closed = [];
    }
    allocId() { return this.nextId++; }
    lastPrice(sym) { return this.lastPrices.get(sym); }
    setLastPrice(sym, p) { this.lastPrices.set(sym, p); }
    snapshot() {
      let margin = 0, unreal = 0;
      for (const p of this.positions) { margin += p.margin; unreal += p.pnl; }
      for (const o of this.orders) margin += o.reserved;
      const equity = this.balance + unreal;
      return { balance: this.balance, equity, marginUsed: margin, freeMargin: Math.max(0, equity - margin),
               realizedPnl: this.realized, unrealizedPnl: unreal, fees: this.fees };
    }
    placeOrder(sym, side, kind, qty, limit, stop, sl, tp, now) {
      if (!(qty > 0)) throw new EngineError(ERR.InvalidQuantity);
      const last = this.lastPrice(sym);
      if (!(last > 0)) throw new EngineError(ERR.NoMarketPrice);
      let ref;
      if (kind === 'MARKET') ref = last;
      else if (kind === 'LIMIT' || kind === 'STOP_LIMIT') { if (!(limit > 0)) throw new EngineError(ERR.InvalidPrice); ref = limit; }
      else ref = stop;
      if ((kind === 'STOP' || kind === 'STOP_LIMIT') && !(stop > 0)) throw new EngineError(ERR.InvalidPrice);
      if (!protectiveOk(side, ref, sl, tp)) throw new EngineError(ERR.InvalidPrice);
      const req = Math.trunc(notional(ref, qty) / LEVERAGE);
      if (req + feeMicro(notional(ref, qty)) > this.snapshot().freeMargin) throw new EngineError(ERR.InsufficientMargin);
      const order = { id: this.allocId(), symbolId: sym, side, kind, status: 'PENDING', qty, limit, stop, sl, tp, reserved: req, createdMs: now };
      if (order.kind === 'STOP' || order.kind === 'STOP_LIMIT') {
        if (stopReached(side, stop, last)) order.kind = order.kind === 'STOP' ? 'MARKET' : 'LIMIT';
      }
      const fillsNow = order.kind === 'MARKET' || (order.kind === 'LIMIT' && limitReached(side, limit, last));
      if (fillsNow) { order.status = 'FILLED'; order.reserved = 0; this.executeFill(order, last, now); }
      else this.orders.push(order);
      return order;
    }
    executeFill(order, price, now) {
      const n = notional(price, order.qty), fee = feeMicro(n);
      this.balance -= fee; this.fees += fee;
      pushBounded(this.fills, { id: this.allocId(), orderId: order.id, symbolId: order.symbolId, side: order.side, qty: order.qty, price, fee, ms: now });
      this.positions.push({ id: this.allocId(), symbolId: order.symbolId, side: order.side, qty: order.qty, entry: price, mark: price,
                            sl: order.sl, tp: order.tp, margin: Math.trunc(n / LEVERAGE), pnl: 0, openedMs: now });
    }
    closePosition(id, qty, now, reason = 'MANUAL') {
      if (qty < 0) throw new EngineError(ERR.InvalidQuantity);
      const idx = this.positions.findIndex((p) => p.id === id);
      if (idx < 0) throw new EngineError(ERR.PositionNotFound);
      const pos = this.positions[idx];
      const exit = this.lastPrice(pos.symbolId) ?? pos.mark;
      const cq = qty === 0 || qty >= pos.qty ? pos.qty : qty;
      const pnl = pnlMicro(pos.side, pos.entry, exit, cq);
      const fee = feeMicro(notional(exit, cq));
      this.balance += pnl - fee; this.realized += pnl; this.fees += fee;
      if (cq === pos.qty) this.positions.splice(idx, 1);
      else {
        const rem = pos.qty - cq;
        this.positions[idx] = { ...pos, qty: rem, margin: Number((big(pos.margin) * big(rem)) / big(pos.qty)), pnl: pnlMicro(pos.side, pos.entry, exit, rem) };
      }
      pushBounded(this.fills, { id: this.allocId(), orderId: 0, symbolId: pos.symbolId, side: pos.side === 'LONG' ? 'SHORT' : 'LONG', qty: cq, price: exit, fee, ms: now });
      const closed = { id: pos.id, symbolId: pos.symbolId, side: pos.side, qty: cq, entry: pos.entry, exit, pnl, fee, reason, ms: now };
      pushBounded(this.closed, closed);
      return closed;
    }
    modifyPosition(id, sl, tp) {
      const p = this.positions.find((x) => x.id === id);
      if (!p) throw new EngineError(ERR.PositionNotFound);
      if (!protectiveOk(p.side, p.mark, sl, tp)) throw new EngineError(ERR.InvalidPrice);
      p.sl = sl; p.tp = tp;
    }
    cancelOrder(id) {
      const i = this.orders.findIndex((o) => o.id === id);
      if (i < 0) throw new EngineError(ERR.OrderNotFound);
      const o = this.orders.splice(i, 1)[0]; o.status = 'CANCELLED'; return o;
    }
    mark(sym, price, now) {
      this.setLastPrice(sym, price);
      for (let i = 0; i < this.orders.length;) {
        const o = this.orders[i];
        if (o.symbolId !== sym) { i++; continue; }
        if (o.kind === 'STOP_LIMIT' && stopReached(o.side, o.stop, price)) o.kind = 'LIMIT';
        const trig = o.kind === 'LIMIT' ? limitReached(o.side, o.limit, price) : o.kind === 'STOP' ? stopReached(o.side, o.stop, price) : false;
        if (trig) { this.orders.splice(i, 1); o.status = 'FILLED'; o.reserved = 0; this.executeFill(o, price, now); continue; }
        i++;
      }
      const toClose = [];
      for (const p of this.positions) {
        if (p.symbolId !== sym) continue;
        p.mark = price; p.pnl = pnlMicro(p.side, p.entry, price, p.qty);
        const hitSl = p.sl > 0 && (p.side === 'LONG' ? price <= p.sl : price >= p.sl);
        const hitTp = p.tp > 0 && (p.side === 'LONG' ? price >= p.tp : price <= p.tp);
        if (hitSl) toClose.push([p.id, 'STOP_LOSS']); else if (hitTp) toClose.push([p.id, 'TAKE_PROFIT']);
      }
      return toClose.map(([id, r]) => this.closePosition(id, 0, now, r));
    }
  }

  // ---------- dom ----------
  function levelSize(i, seed) {
    let x = seed ^ (big(i + 1) * 0x9E3779B97F4A7C15n & 0xFFFFFFFFFFFFFFFFn);
    x ^= x >> 31n; x = (x * 0xBF58476D1CE4E5B9n) & 0xFFFFFFFFFFFFFFFFn; x ^= x >> 29n;
    return (i + 1) * 120000 + Number(x % 900000n);
  }
  function syntheticBook(sym, midMicro, tickMicro, levels) {
    const tick = tickMicro > 0 ? tickMicro : 1;
    const mid = Math.trunc(midMicro / tick) * tick;
    const seed = (big(mid) ^ (big(sym) << 40n)) & 0xFFFFFFFFFFFFFFFFn;
    const seed2 = seed ^ 0x5555555555555555n;
    const bids = [], asks = [];
    let cb = 0, ca = 0;
    for (let i = 0; i < levels; i++) {
      const bs = levelSize(i, seed), as = levelSize(i, seed2);
      cb += bs; ca += as;
      const bp = mid - i * tick;
      bids.push({ p: fromMicro(bp > 0 ? bp : tick), s: fromMicro(bs), c: fromMicro(cb) });
      asks.push({ p: fromMicro(mid + tick + i * tick), s: fromMicro(as), c: fromMicro(ca) });
    }
    const spread = bids.length && asks.length ? asks[0].p - bids[0].p : 0;
    const imbalance = cb + ca > 0 ? (cb - ca) / (cb + ca) : 0;
    return { bids, asks, spread, imbalance };
  }

  // ---------- geometry (alerts) ----------
  const ALERT_COOLDOWN_SEC = 30;
  function linePriceAt(a, t) {
    if (!a.enabled) return null;
    if (a.kind === 'horizontal') return a.p1;
    if (a.t2 === a.t1) return null;
    const lo = Math.min(a.t1, a.t2), hi = Math.max(a.t1, a.t2);
    const inside = a.kind === 'trendline' ? t >= lo && t <= hi : a.kind === 'ray' ? (a.t2 >= a.t1 ? t >= a.t1 : t <= a.t1) : true;
    if (!inside) return null;
    return a.p1 + ((a.p2 - a.p1) / (a.t2 - a.t1)) * (t - a.t1);
  }
  function evaluateAlerts(lines, sym, prev, price, now) {
    const fired = [];
    for (const a of lines) {
      if (a.symbolId !== sym) continue;
      const lp = linePriceAt(a, now);
      if (lp === null) continue;
      const crossed = (prev < lp) !== (price < lp);
      const cooled = a.last === 0 || (now >= a.last && now - a.last >= ALERT_COOLDOWN_SEC);
      if (crossed && cooled) { a.last = now; fired.push({ alertId: a.id, symbolId: sym, linePrice: lp, price, label: a.label, t: now }); }
    }
    return fired;
  }

  // ---------- replay ----------
  class Replay {
    constructor(len) { this.state = 'off'; this.len = len; this.cursor = Math.max(0, len - 1); this.speed = 1; this.tf = '1m'; }
    start(i) { this.state = 'paused'; this.seek(i); }
    stop() { this.state = 'off'; this.cursor = Math.max(0, this.len - 1); }
    play() { if (this.state !== 'off') this.state = 'playing'; }
    pause() { if (this.state !== 'off') this.state = 'paused'; }
    setSpeed(s) { if ([1, 2, 5, 10].includes(s)) this.speed = s; }
    seek(i) { this.cursor = this.len === 0 ? 0 : Math.min(Math.max(0, i), this.len - 1); }
    step() {
      if (this.state === 'off' || this.len === 0) return;
      const target = this.cursor + this.speed;
      if (target >= this.len - 1) { this.cursor = this.len - 1; this.state = 'paused'; } else this.cursor = target;
    }
    tick() { if (this.state === 'playing') this.step(); }
  }

  // ---------- adapters (seed data) ----------
  const MASK = 0xFFFFFFFFFFFFFFFFn;
  function makeRng(seed) {
    let x = seed & MASK;
    return function () {
      x ^= x >> 12n; x ^= (x << 25n) & MASK; x ^= x >> 27n;
      const mixed = (x * 0x2545F4914F6CDD1Dn) & MASK;
      return Number(mixed >> 11n) / 9007199254740992;
    };
  }
  const BASE = { 1: 96500, 2: 3420, 3: 218.5, 4: 2.45 };
  const MVOL = { 1: 0.00055, 2: 0.0007, 3: 0.00095, 4: 0.00105 };
  const VSCALE = { 1: 14, 2: 160, 3: 2400, 4: 180000 };
  const seedFor = (sym, salt) => (0xA17C4A279E3779B9n ^ (big(sym) << 32n) ^ big(salt)) & MASK;
  function walk(rng, start, t0, step, count, vol, vs) {
    const bars = new Array(count);
    let price = start;
    for (let i = 0; i < count; i++) {
      const o = price;
      const drift = (rng() - 0.5) * 2 * o * vol;
      const c = o + drift > o * 0.5 ? o + drift : o;
      const up = rng() * o * vol * 0.8, dn = rng() * o * vol * 0.8;
      const h = Math.max(o, c) + up;
      const rl = Math.min(o, c) - dn;
      const l = rl > 0 ? rl : Math.min(o, c) * 0.99;
      bars[i] = { t: t0 + i * step, o, h, l, c, v: vs * (0.3 + rng() * 1.7) };
      price = c;
    }
    return bars;
  }
  const INSTRUMENTS = [
    { id: 1, symbol: 'BTCUSD', base: 'BTC', quote: 'USD', tick: 0.1, maxLeverage: 20 },
    { id: 2, symbol: 'ETHUSD', base: 'ETH', quote: 'USD', tick: 0.01, maxLeverage: 20 },
    { id: 3, symbol: 'SOLUSD', base: 'SOL', quote: 'USD', tick: 0.01, maxLeverage: 10 },
    { id: 4, symbol: 'XRPUSD', base: 'XRP', quote: 'USD', tick: 0.0001, maxLeverage: 10 },
  ];
  function minuteHistory(sym, minutes, endSec) {
    const endMin = Math.floor(endSec / 60) * 60;
    return walk(makeRng(seedFor(sym, 1)), BASE[sym], endMin - (minutes - 1) * 60, 60, minutes, MVOL[sym], VSCALE[sym]);
  }
  function dailyHistory(sym, days, firstMinuteSec, anchor) {
    const firstDay = Math.floor(firstMinuteSec / 86400) * 86400;
    const bars = walk(makeRng(seedFor(sym, 2)), BASE[sym], firstDay - days * 86400, 86400, days, MVOL[sym] * 38, VSCALE[sym] * 1440);
    const k = anchor / bars[bars.length - 1].c;
    for (const b of bars) { b.o *= k; b.h *= k; b.l *= k; b.c *= k; }
    return bars;
  }

  // ---------- the local backend: same API as the server ----------
  const HISTORY_MINUTES = 30 * 1440;
  const DAILY_DAYS = 700;

  class LocalBackend {
    constructor(opts = {}) {
      this.kind = 'local';
      const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
      this.engine = new PaperEngine();
      this.rng = makeRng(0x0BAD5EED12345678n);
      this.markets = INSTRUMENTS.map((inst) => {
        const minutes = minuteHistory(inst.id, opts.minutes ?? HISTORY_MINUTES, now);
        const dailyOld = dailyHistory(inst.id, DAILY_DAYS, minutes[0].t, minutes[0].o);
        const last = minutes[minutes.length - 1].c;
        this.engine.setLastPrice(inst.id, toMicro(last));
        return { inst, minutes, dailyOld, last, replay: new Replay(minutes.length) };
      });
      this.alerts = []; this.nextAlertId = 1; this.events = []; this.seq = 1; this.listeners = [];
      if (opts.autoTick !== false) this.timer = setInterval(() => this.tick(Date.now()), 500);
    }
    market(sym) { const m = this.markets.find((x) => x.inst.id === sym); if (!m) throw new EngineError('Unknown symbol'); return m; }
    barsFor(m, tf, cutoff) {
      const all = m.minutes;
      const vis = cutoff == null ? all.length : findBarIndex(all, cutoff) + 1;
      const mins = vis === all.length ? all : all.slice(0, vis);
      if (tf === '1m') return mins.map((b) => ({ ...b }));
      const daily = () => m.dailyOld.filter((b) => cutoff == null || b.t <= cutoff).map((b) => ({ ...b })).concat(resample(mins, 86400));
      if (tf === '1d') return daily();
      if (tf === '1w') return resample(daily(), 604800);
      return resample(mins, TF_SECS[tf]);
    }
    replayCutoff(m) {
      if (m.replay.state === 'off') return null;
      const bars = this.barsFor(m, m.replay.tf, null);
      if (!bars.length) return null;
      return bars[Math.min(m.replay.cursor, bars.length - 1)].t + TF_SECS[m.replay.tf] - 1;
    }
    quote(m) {
      const b = syntheticBook(m.inst.id, toMicro(m.last), toMicro(m.inst.tick), 1);
      return { bid: b.bids[0].p, ask: b.asks[0].p };
    }
    change24h(m) {
      const bars = m.minutes, now = bars[bars.length - 1].t, i = findBarIndex(bars, now - 86400);
      return i < 0 ? 0 : ((m.last - bars[i].c) / bars[i].c) * 100;
    }
    async instruments() {
      return this.markets.map((m) => ({ ...m.inst, last: m.last, ...this.quote(m), change24h: this.change24h(m) }));
    }
    async candles(q) {
      const m = this.market(q.symbol);
      const tf = TF_SECS[q.tf] ? q.tf : '1m';
      const limit = Math.min(5000, Math.max(10, q.limit || 500));
      // Indicators see the shown bars plus 1,500 earlier ones: enough for EMAs to settle
      // and for VWAP to start at its session, without scanning all 30 days each refresh.
      const bars = this.barsFor(m, tf, this.replayCutoff(m)).slice(-(limit + 1500));
      const shown = bars.slice(-limit);
      const from = shown.length ? shown[0].t : 0;
      const cut = (pts) => pts.filter((p) => p.t >= from && isFinite(p.v));
      const per = (v, d) => Math.min(500, Math.max(1, v || d));
      const bb = bollinger(bars, per(q.bb, 20), q.bbk > 0 && q.bbk <= 10 ? q.bbk : 2);
      const md = macd(bars, 12, 26, 9);
      const st = stochastic(bars, per(q.stochk, 14), per(q.stochd, 3));
      return {
        symbolId: q.symbol, tf, replay: m.replay.state, candles: shown,
        sma: cut(sma(bars, per(q.sma, 20))), ema: cut(ema(bars, per(q.ema, 50))),
        bbUpper: cut(bb.upper), bbMiddle: cut(bb.middle), bbLower: cut(bb.lower),
        vwap: cut(vwap(bars, tf === '1d' || tf === '1w' ? 0 : 86400)), rsi: cut(rsi(bars, per(q.rsi, 14))),
        macd: cut(md.macd), macdSignal: cut(md.signal), macdHist: cut(md.hist),
        atr: cut(atr(bars, per(q.atr, 14))), stochK: cut(st.k), stochD: cut(st.d),
      };
    }
    async dom(sym, levels = 12) { const m = this.market(sym); return syntheticBook(sym, toMicro(m.last), toMicro(m.inst.tick), Math.min(50, Math.max(1, levels))); }
    async account() {
      const e = this.engine, s = e.snapshot();
      const M = fromMicro;
      return {
        account: { balance: M(s.balance), equity: M(s.equity), marginUsed: M(s.marginUsed), freeMargin: M(s.freeMargin),
                   unrealizedPnl: M(s.unrealizedPnl), realizedPnl: M(s.realizedPnl), fees: M(s.fees) },
        positions: e.positions.map((p) => ({ id: p.id, symbolId: p.symbolId, side: p.side, qty: M(p.qty), entry: M(p.entry), mark: M(p.mark),
                                             sl: M(p.sl), tp: M(p.tp), margin: M(p.margin), pnl: M(p.pnl), openedMs: p.openedMs })),
        orders: e.orders.map((o) => ({ id: o.id, symbolId: o.symbolId, side: o.side, kind: o.kind, qty: M(o.qty), limit: M(o.limit), stop: M(o.stop),
                                       sl: M(o.sl), tp: M(o.tp), reserved: M(o.reserved), createdMs: o.createdMs })),
        fills: e.fills.slice(-100).reverse().map((f) => ({ ...f, qty: M(f.qty), price: M(f.price), fee: M(f.fee) })),
        closed: e.closed.slice(-100).reverse().map((c) => ({ ...c, qty: M(c.qty), entry: M(c.entry), exit: M(c.exit), pnl: M(c.pnl), fee: M(c.fee) })),
      };
    }
    async placeOrder(q) {
      this.market(q.symbol);
      const side = q.side === 'SHORT' || q.side === 'SELL' ? 'SHORT' : 'LONG';
      const kind = q.kind || 'MARKET';
      if (!['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'].includes(kind)) throw new EngineError('Unknown order kind');
      const o = this.engine.placeOrder(q.symbol, side, kind, toMicro(q.qty || 0), toMicro(q.price || 0), toMicro(q.stop || 0), toMicro(q.sl || 0), toMicro(q.tp || 0), Date.now());
      return { ok: true, orderId: o.id, filled: o.status === 'FILLED' };
    }
    async cancelOrder(id) { this.engine.cancelOrder(id); return { ok: true }; }
    async closePosition(id, qty = 0) { const c = this.engine.closePosition(id, toMicro(qty), Date.now()); return { ok: true, realizedPnl: fromMicro(c.pnl), fee: fromMicro(c.fee) }; }
    async modifyPosition(id, sl, tp) { this.engine.modifyPosition(id, toMicro(sl || 0), toMicro(tp || 0)); return { ok: true }; }
    async resetAccount() { this.engine.reset(); return { ok: true }; }
    async alertsList(sym) { return this.alerts.filter((a) => !sym || a.symbolId === sym).map(({ last, ...a }) => a); }
    async createAlert(q) {
      this.market(q.symbol);
      if (!(q.p1 > 0)) throw new EngineError('Alert price must be positive');
      const kind = ['trendline', 'ray', 'extended'].includes(q.kind) ? q.kind : 'horizontal';
      if (kind !== 'horizontal' && q.t1 === q.t2) throw new EngineError('A sloped alert needs two different times');
      const label = String(q.label || '').slice(0, 80);
      const a = { id: this.nextAlertId++, symbolId: q.symbol, kind, t1: q.t1 || 0, p1: q.p1, t2: q.t2 || 0, p2: q.p2 ?? q.p1, enabled: true, label, last: 0 };
      this.alerts.push(a);
      const { last, ...out } = a;
      return { ok: true, alert: out };
    }
    async deleteAlert(id) {
      const i = this.alerts.findIndex((a) => a.id === id);
      if (i < 0) throw new EngineError('Alert not found');
      this.alerts.splice(i, 1); return { ok: true };
    }
    replayJson(m) {
      const bars = this.barsFor(m, m.replay.tf, null);
      return { ok: true, state: m.replay.state, tf: m.replay.tf, cursor: m.replay.cursor, len: bars.length, speed: m.replay.speed,
               time: bars[m.replay.cursor] ? bars[m.replay.cursor].t : 0 };
    }
    async replay(sym) { return this.replayJson(this.market(sym)); }
    async replayAction(q) {
      const m = this.market(q.symbol), r = m.replay;
      switch (q.action) {
        case 'start': {
          const tf = TF_SECS[q.tf] ? q.tf : '1m';
          const len = this.barsFor(m, tf, null).length;
          r.tf = tf; r.len = len; r.start(q.index ?? Math.max(0, len - 100)); break;
        }
        case 'play': r.play(); break;
        case 'pause': r.pause(); break;
        case 'step': if (r.state === 'playing') r.pause(); r.step(); break;
        case 'speed': r.setSpeed(q.value); break;
        case 'seek': r.seek(q.index || 0); break;
        case 'stop': r.len = this.barsFor(m, r.tf, null).length; r.stop(); break;
        default: throw new EngineError('Unknown replay action');
      }
      return this.replayJson(m);
    }
    pushEvent(e) { this.events.push({ seq: this.seq++, ...e }); if (this.events.length > 200) this.events.shift(); }
    tick(tMs) {
      const tSec = Math.floor(tMs / 1000);
      const newEvents = [];
      for (const m of this.markets) {
        const id = m.inst.id, prev = m.last;
        const step = (this.rng() - 0.5) * 2 * prev * MVOL[id] * 0.1;
        const price = prev + step > prev * 0.5 ? prev + step : prev;
        const vol = VSCALE[id] * 0.02 * (0.2 + this.rng() * 1.8);
        ingestTick(m.minutes, 60, tSec, price, vol);
        m.last = price;
        if (m.minutes.length > HISTORY_MINUTES + 1440) {
          const boundary = (Math.floor(m.minutes[0].t / 86400) + 1) * 86400;
          let cut = 0; while (cut < m.minutes.length && m.minutes[cut].t < boundary) cut++;
          if (cut > 0 && cut < m.minutes.length) { m.dailyOld.push(...resample(m.minutes.slice(0, cut), 86400)); m.minutes = m.minutes.slice(cut); }
        }
        for (const c of this.engine.mark(id, toMicro(price), tMs)) {
          const e = { type: 'close', position: { ...c, qty: fromMicro(c.qty), entry: fromMicro(c.entry), exit: fromMicro(c.exit), pnl: fromMicro(c.pnl), fee: fromMicro(c.fee) } };
          this.pushEvent(e); newEvents.push(e);
        }
        for (const f of evaluateAlerts(this.alerts, id, prev, price, tSec)) { const e = { type: 'alert', ...f }; this.pushEvent(e); newEvents.push(e); }
        m.replay.tick();
      }
      const s = this.engine.snapshot();
      const payload = {
        t: tMs,
        quotes: this.markets.map((m) => ({ id: m.inst.id, last: m.last, ...this.quote(m), change24h: this.change24h(m), replay: m.replay.state })),
        account: { balance: fromMicro(s.balance), equity: fromMicro(s.equity), marginUsed: fromMicro(s.marginUsed), freeMargin: fromMicro(s.freeMargin),
                   unrealizedPnl: fromMicro(s.unrealizedPnl), realizedPnl: fromMicro(s.realizedPnl), fees: fromMicro(s.fees) },
        events: newEvents,
      };
      for (const l of this.listeners) l(payload);
    }
    subscribe(cb) { this.listeners.push(cb); return () => { this.listeners = this.listeners.filter((x) => x !== cb); }; }
  }

  // ---------- the remote backend: talks to the native OpenTick server ----------
  class RemoteBackend {
    constructor(base = '') { this.kind = 'server'; this.base = base; }
    async get(path, params) { return this.call('GET', path, params); }
    async post(path, params) { return this.call('POST', path, params); }
    async call(method, path, params = {}) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      const res = await fetch(`${this.base}${path}${qs.toString() ? '?' + qs : ''}`, { method });
      const body = await res.json();
      if (!res.ok || body.ok === false) throw new EngineError(body.error || `HTTP ${res.status}`);
      return body;
    }
    instruments() { return this.get('/api/instruments'); }
    candles(q) { return this.get('/api/candles', q); }
    dom(symbol, levels = 12) { return this.get('/api/dom', { symbol, levels }); }
    account() { return this.get('/api/account'); }
    placeOrder(q) { return this.post('/api/orders', q); }
    cancelOrder(id) { return this.post('/api/orders/cancel', { id }); }
    closePosition(id, qty = 0) { return this.post('/api/positions/close', { id, qty }); }
    modifyPosition(id, sl, tp) { return this.post('/api/positions/modify', { id, sl, tp }); }
    resetAccount() { return this.post('/api/account/reset'); }
    alertsList(symbol) { return this.get('/api/alerts', { symbol }); }
    createAlert(q) { return this.post('/api/alerts', q); }
    deleteAlert(id) { return this.post('/api/alerts/delete', { id }); }
    replay(symbol) { return this.get('/api/replay', { symbol }); }
    replayAction(q) { return this.post('/api/replay', q); }
    subscribe(cb) {
      const es = new EventSource(`${this.base}/api/stream`);
      es.onmessage = (ev) => { try { cb(JSON.parse(ev.data)); } catch (_) { /* ignore a malformed frame */ } };
      return () => es.close();
    }
  }

  async function connect() {
    const onPages = typeof location !== 'undefined' && (location.protocol === 'file:' || /github\.io$/.test(location.hostname));
    if (!onPages) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 1500);
        const res = await fetch('/api/health', { signal: ctl.signal });
        clearTimeout(timer);
        if (res.ok) {
          const j = await res.json();
          if (j.name === 'opentick') { const be = new RemoteBackend(''); be.server = j.server || 'native'; return be; }
        }
      } catch (_) { /* no server: fall through to the in-browser engine */ }
    }
    return new LocalBackend();
  }

  const OT = {
    SCALE, TF_SECS, INSTRUMENTS, resample, findBarIndex, ingestTick, sma, ema, rsi, macd, bollinger, atr, stochastic, vwap,
    notional, pnlMicro, feeMicro, toMicro, fromMicro, PaperEngine, EngineError, syntheticBook, linePriceAt, evaluateAlerts,
    Replay, minuteHistory, dailyHistory, LocalBackend, RemoteBackend, connect,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = OT;
  else root.OT = OT;
})(typeof window !== 'undefined' ? window : globalThis);
