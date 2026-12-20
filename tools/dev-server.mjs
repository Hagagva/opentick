#!/usr/bin/env node
// UI development server: `node tools/dev-server.mjs [port]`.
// It serves web/ live (no rebuild needed) and answers the same HTTP API as the OpenTick
// binary, backed by the browser engine in web/engine.js. Use it to work on the terminal
// UI without building Rattle; the page shows "LIVE · DEV SERVER" so it is never mistaken
// for the native binary.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OT = createRequire(import.meta.url)(path.join(root, 'web', 'engine.js'));
const be = new OT.LocalBackend();
const port = Number(process.argv[2] || process.env.OPENTICK_PORT || 8080);
const page = () => readFileSync(path.join(root, 'web', 'terminal.src.html'), 'utf8')
  .replace('<script>/*ENGINE*/</script>', `<script>${readFileSync(path.join(root, 'web', 'engine.js'), 'utf8')}</script>`);

// The same request rules as the native server: a malformed number is an error, not a default.
const num = (q, k) => {
  if (!q.has(k)) return undefined;
  const v = q.get(k).trim(), n = Number(v);
  if (v === '' || !Number.isFinite(n)) throw new Error(`Parameter '${k}' must be a number`);
  return n;
};
const token = process.env.OPENTICK_TOKEN || '';
// Without a token, only requests addressed to localhost or an IP address are served, so a
// page that rebinds its domain name to this machine is refused.
const hostAllowed = (host = '') => {
  if (host.startsWith('[')) return host.includes(']');
  const name = host.split(':')[0];
  return name === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(name);
};
// A POST must come from the OpenTick page: it carries X-OpenTick, and any Origin or
// Sec-Fetch-Site the browser adds says same-origin.
const sameOriginPost = (req) => {
  const h = req.headers, origin = h.origin, site = h['sec-fetch-site'];
  if (h['x-opentick'] === undefined) return false;
  if (origin && origin !== `http://${h.host}` && origin !== `https://${h.host}`) return false;
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return true;
};
const fail = (res, status, error) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ ok: false, error })); };
const routes = {
  'GET /api/health': () => ({ ok: true, name: 'opentick', server: 'dev' }),
  'GET /api/instruments': () => be.instruments(),
  'GET /api/candles': (q) => be.candles({ symbol: num(q, 'symbol') || 1, tf: q.get('tf') || '1m', limit: num(q, 'limit'), sma: num(q, 'sma'), ema: num(q, 'ema'),
    bb: num(q, 'bb'), bbk: num(q, 'bbk'), rsi: num(q, 'rsi'), atr: num(q, 'atr'), stochk: num(q, 'stochk'), stochd: num(q, 'stochd') }),
  'GET /api/dom': (q) => be.dom(num(q, 'symbol') || 1, num(q, 'levels') || 12),
  'GET /api/account': () => be.account(),
  'GET /api/alerts': (q) => be.alertsList(num(q, 'symbol') || 0),
  'GET /api/replay': (q) => be.replay(num(q, 'symbol') || 1),
  'POST /api/orders': (q) => be.placeOrder({ symbol: num(q, 'symbol') || 1, side: q.get('side') ?? undefined, kind: q.get('kind') || 'MARKET', qty: num(q, 'qty'),
    price: num(q, 'price'), stop: num(q, 'stop'), sl: num(q, 'sl'), tp: num(q, 'tp') }),
  'POST /api/orders/cancel': (q) => be.cancelOrder(num(q, 'id')),
  'POST /api/positions/close': (q) => be.closePosition(num(q, 'id'), num(q, 'qty')),
  'POST /api/positions/modify': (q) => be.modifyPosition(num(q, 'id'), num(q, 'sl'), num(q, 'tp')),
  'POST /api/account/reset': () => be.resetAccount(),
  'POST /api/alerts': (q) => be.createAlert({ symbol: num(q, 'symbol') || 1, kind: q.get('kind'), p1: num(q, 'p1'), t1: num(q, 't1'), p2: num(q, 'p2'), t2: num(q, 't2'), label: q.get('label') }),
  'POST /api/alerts/delete': (q) => be.deleteAlert(num(q, 'id')),
  'POST /api/replay': (q) => be.replayAction({ symbol: num(q, 'symbol') || 1, action: q.get('action'), tf: q.get('tf'), index: num(q, 'index'), value: num(q, 'value') }),
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!token && !hostAllowed(req.headers.host)) return fail(res, 403, 'Open OpenTick by localhost or an IP address, or set OPENTICK_TOKEN');
  if (token && url.pathname.startsWith('/api/') && url.pathname !== '/api/health'
      && req.headers['x-opentick-token'] !== token && url.searchParams.get('token') !== token) return fail(res, 401, 'This server needs its access token: open the page with ?token=YOUR_TOKEN');
  if (req.method === 'POST' && !sameOriginPost(req)) return fail(res, 403, 'Cross-site requests are not allowed');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(page());
  }
  if (req.method === 'GET' && url.pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    const off = be.subscribe((p) => res.write(`data: ${JSON.stringify(p)}\n\n`));
    return req.on('close', off);
  }
  const route = routes[`${req.method} ${url.pathname}`];
  if (!route) return fail(res, 404, 'Not found');
  try {
    const body = await route(url.searchParams);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body));
  } catch (e) {
    fail(res, 400, e.message);
  }
}).listen(port, '127.0.0.1', () => console.log(`OpenTick dev server (UI work only) on http://127.0.0.1:${port}\nBuilt by @RitOnchain: ${'https://x.com/intent/follow?screen_name=RitOnchain'}`));
