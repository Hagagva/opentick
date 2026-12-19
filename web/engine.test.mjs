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

// ---------- live backend, against a fake Binance ----------
{
  const now = Math.floor(Date.now() / 1000);
  const IV = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800 };
  const base = { BTCUSDT: 47000, ETHUSDT: 3000, SOLUSDT: 150, XRPUSDT: 0.5 };
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    const u = new URL(url), sym = u.searchParams.get('symbol');
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.pathname === '/api/v3/klines') {
      const step = IV[u.searchParams.get('interval')], n = +u.searchParams.get('limit');
      const end = Math.floor(now / step) * step;
      return json(Array.from({ length: n }, (_, i) => { const p = base[sym] * (1 + 0.001 * Math.sin(i)); return [(end - (n - 1 - i) * step) * 1000, String(p), String(p * 1.002), String(p * 0.998), String(p * 1.0005), '12.5']; }));
    }
    if (u.pathname === '/api/v3/ticker/24hr') return json(Object.keys(base).map((s) => ({ symbol: s, priceChangePercent: '1.25' })));
    if (u.pathname === '/api/v3/ticker/bookTicker') return json(Object.keys(base).map((s) => ({ symbol: s, bidPrice: String(base[s] - 0.01), askPrice: String(base[s] + 0.01) })));
    if (u.pathname === '/api/v3/depth') return json({ bids: [['46999.99', '1.5'], ['46999.5', '2']], asks: [['47000.01', '1'], ['47000.5', '3']] });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  let sock;
  class FakeWS { constructor(url) { this.url = url; sock = this; } close() { this.closed = true; } }
  const live = await OT.LiveBackend.create({ fetch: fakeFetch, WebSocket: FakeWS });
  const inst = await live.instruments();
  assert.deepEqual(inst.map((i) => i.symbol), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT']);
  assert.equal(inst[0].change24h, 1.25);
  assert.ok(sock.url.includes('btcusdt@aggTrade') && sock.url.includes('xrpusdt@miniTicker'));
  for (const tf of Object.keys(IV)) {
    const c = await live.candles({ symbol: 1, tf, limit: 1500 });
    assert.equal(c.candles.length, 1000, `${tf} candles`);
    assert.ok(c.sma.length > 0 && c.rsi.length > 0 && c.macd.length > 0, `${tf} indicators`);
  }
  // a trade arrives on the stream; the next tick applies it to candles, account and alerts
  await live.createAlert({ symbol: 1, kind: 'horizontal', p1: 47100, label: 'live test' });
  const seen = [];
  live.subscribe((p) => seen.push(p));
  sock.onmessage({ data: JSON.stringify({ stream: 'btcusdt@aggTrade', data: { e: 'aggTrade', s: 'BTCUSDT', p: '47200', q: '0.5' } }) });
  sock.onmessage({ data: JSON.stringify({ stream: 'btcusdt@bookTicker', data: { s: 'BTCUSDT', b: '47199.9', a: '47200.1' } }) });
  live.tick(Date.now());
  assert.equal(seen[0].quotes[0].last, 47200);
  assert.equal(seen[0].quotes[0].bid, 47199.9);
  assert.equal(seen[0].events.filter((e) => e.type === 'alert').length, 1, 'alert fired on the live cross');
  const c1 = await live.candles({ symbol: 1, tf: '1m', limit: 10 });
  assert.equal(c1.candles[c1.candles.length - 1].c, 47200);
  const w = await live.candles({ symbol: 1, tf: '1w', limit: 10 });
  assert.equal(w.candles[w.candles.length - 1].c, 47200);
  // paper trading at the live price
  const r = await live.placeOrder({ symbol: 1, side: 'LONG', kind: 'MARKET', qty: 0.1 });
  assert.ok(r.filled);
  assert.equal((await live.account()).positions[0].entry, 47200);
  const book = await live.dom(1, 12);
  assert.equal(book.bids[0].p, 46999.99);
  const rp = await live.replayAction({ symbol: 1, action: 'start', tf: '1h', index: 500 });
  assert.equal(rp.cursor, 500);
  await live.replayAction({ symbol: 1, action: 'stop' });
  live.close();
  // Binance unreachable: create() fails, so connect() would use simulated data
  await assert.rejects(OT.LiveBackend.create({ fetch: async () => ({ ok: false, status: 451, json: async () => ({}) }), WebSocket: FakeWS }));
  console.log('ok   live backend (fake Binance): candles, stream, alerts, orders, depth, replay, fallback');
}
console.log(`\n${passed + 2} tests passed`);
