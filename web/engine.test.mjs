// Tests for the browser engine: `node web/engine.test.mjs`.
// They mirror tests/src/lib.rt, so both engines are held to the same numbers.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const OT = createRequire(import.meta.url)('./engine.js');
const S = OT.SCALE;
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok  ', name); };

const ramp = (n) => Array.from({ length: n }, (_, i) => {
  const p = 100 + i * 0.5;
  return { t: 1700000100 + i * 60, o: p, h: p + 1, l: p - 1, c: p + 0.2, v: 50 };
});

test('indicator lengths', () => {
  const b = ramp(60);
  assert.equal(OT.sma(b, 10).length, 51);
  assert.equal(OT.ema(b, 10).length, 51);
  assert.equal(OT.rsi(b, 14).length, 46);
  assert.equal(OT.atr(b, 14).length, 46);
  assert.equal(OT.vwap(b, 0).length, 60);
  const m = OT.macd(b, 12, 26, 9);
  assert.equal(m.macd.length, 35);
  assert.equal(m.hist.length, 27);
  assert.equal(OT.bollinger(b, 20, 2).upper.length, 41);
  const st = OT.stochastic(b, 14, 3);
  assert.equal(st.k.length, 47);
  assert.equal(st.d.length, 45);
});

test('indicator values', () => {
  const b = ramp(60);
  assert.ok(Math.abs(OT.sma(b, 10)[0].v - 102.45) < 1e-9);
  assert.ok(Math.abs(OT.rsi(b, 14)[0].v - 100) < 1e-9);
  assert.ok(Math.abs(OT.atr(b, 14)[0].v - 2) < 1e-9);
});

test('paper trade round trip', () => {
  const e = new OT.PaperEngine();
  e.setLastPrice(1, 50000 * S);
  const o = e.placeOrder(1, 'LONG', 'MARKET', S, 0, 0, 0, 0, 1000);
  assert.equal(o.id, 1);
  assert.equal(e.positions.length, 1);
  assert.equal(e.fees, 20 * S);
  e.mark(1, 51000 * S, 2000);
  assert.equal(e.positions[0].pnl, 1000 * S);
  const c = e.closePosition(e.positions[0].id, 0, 3000);
  assert.equal(c.pnl, 1000 * S);
  assert.equal(e.positions.length, 0);
  assert.equal(e.balance, 100959600000);
});

test('limit, stop loss and partial close', () => {
  const e = new OT.PaperEngine();
  e.setLastPrice(1, 100 * S);
  e.placeOrder(1, 'LONG', 'LIMIT', 10 * S, 95 * S, 0, 90 * S, 0, 0);
  assert.equal(e.orders.length, 1);
  assert.equal(e.snapshot().marginUsed, 95 * S);
  e.mark(1, 95 * S, 1);
  assert.equal(e.orders.length, 0);
  assert.equal(e.positions.length, 1);
  e.mark(1, 97 * S, 2);
  e.closePosition(e.positions[0].id, 5 * S, 3);
  assert.equal(e.positions[0].qty, 5 * S);
  assert.equal(e.mark(1, 89 * S, 4).length, 1);
  assert.equal(e.positions.length, 0);
  assert.throws(() => e.placeOrder(1, 'LONG', 'MARKET', S, 0, 0, 200 * S, 0, 5));
});

test('stop and stop-limit orders', () => {
  const e = new OT.PaperEngine();
  e.setLastPrice(1, 100 * S);
  e.placeOrder(1, 'LONG', 'STOP', S, 0, 105 * S, 0, 0, 0);
  e.placeOrder(1, 'SHORT', 'STOP_LIMIT', S, 94 * S, 95 * S, 0, 0, 0);
  e.mark(1, 104 * S, 1);
  assert.equal(e.positions.length, 0);
  e.mark(1, 105 * S, 2);
  assert.equal(e.positions.length, 1);
  e.mark(1, 95 * S, 3); // stop hit: becomes a sell limit at 94, which 95 already satisfies
  assert.equal(e.positions.length, 2);
  assert.equal(e.orders.length, 0);
});

test('series and book', () => {
  const book = OT.syntheticBook(1, 96500 * S, 100000, 10);
  assert.equal(book.bids.length, 10);
  assert.ok(Math.abs(book.spread - 0.1) < 1e-9);
  const bars = [];
  OT.ingestTick(bars, 60, 120, 100, 10);
  OT.ingestTick(bars, 60, 135, 102.5, 5);
  assert.equal(bars.length, 1);
  assert.equal(bars[0].h, 102.5);
  OT.ingestTick(bars, 60, 185, 101, 1);
  assert.equal(bars.length, 2);
  assert.equal(bars[1].o, 102.5);
  const r = ramp(60);
  assert.equal(OT.findBarIndex(r, r[10].t + 5), 10);
  assert.equal(OT.findBarIndex(r, 0), -1);
  assert.equal(OT.resample(r, 300).length, 12);
});

test('alerts and replay', () => {
  const lines = [{ id: 1, symbolId: 1, kind: 'horizontal', p1: 100, enabled: true, last: 0, label: 'level' }];
  assert.equal(OT.evaluateAlerts(lines, 1, 99, 101, 1000).length, 1);
  assert.equal(OT.evaluateAlerts(lines, 1, 101, 99, 1010).length, 0);
  assert.equal(OT.evaluateAlerts(lines, 1, 99, 101, 1100).length, 1);
  const rp = new OT.Replay(50);
  rp.start(10); rp.setSpeed(5); rp.play(); rp.tick();
  assert.equal(rp.cursor, 15);
  rp.seek(1000); assert.equal(rp.cursor, 49);
  rp.tick(); assert.equal(rp.state, 'paused');
});

test('seed history is continuous', () => {
  const mins = OT.minuteHistory(1, 1440, 1797700000);
  assert.equal(mins.length, 1440);
  assert.equal(mins[1439].t, Math.floor(1797700000 / 60) * 60);
  const days = OT.dailyHistory(1, 30, mins[0].t, mins[0].o);
  assert.equal(days.length, 30);
  assert.ok(Math.abs(days[29].c - mins[0].o) < 1e-6);
});

console.log('ok   local backend: candles, orders, alerts, replay');
const be = new OT.LocalBackend({ autoTick: false, nowSec: 1797700000 });
const t0 = Date.now();
const all = {};
for (const tf of Object.keys(OT.TF_SECS)) all[tf] = await be.candles({ symbol: 1, tf, limit: 500 });
console.log('     candles for 8 timeframes in', Date.now() - t0, 'ms;', Object.entries(all).map(([k, v]) => `${k}:${v.candles.length}`).join(' '));
assert.ok(all['4h'].candles.length >= 150, '4h has history');
assert.ok(all['1d'].candles.length >= 500, '1d has history');
assert.ok(all['1w'].candles.length >= 100, '1w has history');
const d = all['1d'].candles, m1 = all['1m'].candles;
assert.ok(Math.abs(d[d.length - 1].c - m1[m1.length - 1].c) < 1e-9, 'daily and 1m agree on the last price');
const r1 = await be.placeOrder({ symbol: 1, side: 'LONG', kind: 'MARKET', qty: 0.5 });
assert.ok(r1.filled);
await assert.rejects(be.placeOrder({ symbol: 1, side: 'LONG', kind: 'MARKET', qty: 1000 }));
const acct = await be.account();
assert.equal(acct.positions.length, 1);
const last = (await be.instruments())[0].last;
await be.createAlert({ symbol: 1, kind: 'horizontal', p1: last * 1.00001, label: 'test' });
const seen = [];
be.subscribe((p) => seen.push(...p.events));
for (let i = 0; i < 400 && !seen.length; i++) be.tick(1797700000000 + i * 500);
console.log('     alert events after ticks:', seen.length);
const rp = await be.replayAction({ symbol: 1, action: 'start', tf: '1h', index: 100 });
assert.equal(rp.cursor, 100);
const rc = await be.candles({ symbol: 1, tf: '1h', limit: 500 });
assert.equal(rc.candles[rc.candles.length - 1].t, rp.time);
await be.replayAction({ symbol: 1, action: 'stop' });
console.log(`\n${passed + 1} tests passed`);
