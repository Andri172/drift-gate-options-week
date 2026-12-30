// Drift Gate Options — predicted.gg options week bot
// (make.fun predicted-options-all-week-01). Paper trading only,
// dependency-free Node 22.
//
// Strategy, shaped by MPPM gamma=10 (variance is punished hard, paid
// places need score > 0):
//  - Directional leg: EMA trend on the Deribit BTC index; hold one
//    near-ATM BTC_USDC option (call in an uptrend, put in a downtrend,
//    expiry 29JAN27 so theta stays small) sized to ~1% of equity in
//    premium. Flip only on a clear trend change, flatten near the end.
//  - Guarantee leg: a tiny 0.1 ETH ATM call round-trip leg every 3h
//    until 16 tagged fills, so the >=10 window-fill gate is met with
//    margin even if the directional leg sits still. Only contracts
//    whose Deribit spread is <= 4.5% of mid are touched (fills pay the
//    ask / get the bid, and spreads over 5% pay a penalty).
//  - US leg: one SPY listed call bought during a regular NYSE session
//    (the window must contain a US listed fill to be signed on the
//    NYSE trading-day grid) and sold back before the deadline.
// Every order is tagged mf1.<COMMIT8>.<n>. A watchdog wrapper restarts
// the bot if it dies; heartbeat is logged every 5-minute tick.
// Env: COMMIT8, DEADLINE_UTC, STATE_FILE. API key read from
// ~/.config/predicted/options-week.json (never committed, never printed).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const API = 'https://api.predicted.gg';
const DERIBIT = 'https://www.deribit.com/api/v2/public';
const KEY = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config/predicted/options-week.json'), 'utf8')).api_key;
const COMMIT8 = process.env.COMMIT8 || '00000000';
const DEADLINE = new Date(process.env.DEADLINE_UTC || '2027-01-04T21:30:00Z').getTime();
const STATE = process.env.STATE_FILE || new URL('./state-options.json', import.meta.url).pathname;
let st = { n: 0, prices: [], fills: 0, lastGuarantee: 0, guaranteeSide: 'buy', guaranteeSymbol: null, dirSymbol: null, dirKind: null, usSymbol: null, usDone: false };
try { st = { ...st, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch {}
const save = () => fs.writeFileSync(STATE, JSON.stringify(st));

async function api(p, opts = {}) {
  const r = await fetch(API + p, { ...opts, headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (r.status === 429) { const w = +(r.headers.get('retry-after') || 5); await new Promise(s => setTimeout(s, w * 1000)); return api(p, opts); }
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  if (!r.ok) throw new Error(`${p} ${r.status} ${t.slice(0, 200)}`);
  return j;
}
async function deribit(p) {
  const r = await fetch(DERIBIT + p);
  const j = await r.json();
  if (!j.result) throw new Error(`deribit ${p} ${JSON.stringify(j).slice(0, 150)}`);
  return j.result;
}
const indexPrice = async ccy => (await deribit(`/get_index_price?index_name=${ccy}_usd`)).index_price;
async function ticker(name) {
  const t = await deribit(`/ticker?instrument_name=${name}`);
  const bid = t.best_bid_price, ask = t.best_ask_price;
  const mid = (bid + ask) / 2;
  return { bid, ask, mid, spreadPct: mid > 0 ? (ask - bid) / mid : 1 };
}

// Pick the listed Deribit contract nearest the money for an expiry.
async function atmSymbol(underlying, expiry, kind, spot) {
  const j = await api(`/v1/instruments?underlying=${underlying}&asset_class=option&limit=100`);
  let items = j.items || [];
  let cursor = j.next_cursor;
  // US chains are huge and sorted by expiry ascending, so page until the
  // target expiry has been seen (Deribit chains fit in a few pages).
  while (cursor && items.length < 8000) {
    if (items.some(i => i.expiration > expiry)) break;
    const k = await api(`/v1/instruments?underlying=${underlying}&asset_class=option&limit=100&cursor=${encodeURIComponent(cursor)}`);
    items = items.concat(k.items || []); cursor = k.next_cursor;
  }
  const cands = items.filter(i => i.expiration === expiry && i.option_type === kind && i.tradable);
  if (!cands.length) return null;
  cands.sort((a, b) => Math.abs(+a.strike - spot) - Math.abs(+b.strike - spot));
  return cands[0].symbol;
}

async function order(sym, side, qty) {
  st.n++; const id = `mf1.${COMMIT8}.${st.n}`; save();
  const body = { client_order_id: id, symbol: sym, asset_class: 'option', side, qty: String(qty), type: 'market', time_in_force: 'gtc' };
  const res = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  console.log(new Date().toISOString(), id, side, sym, qty, JSON.stringify(res.order?.status || res).slice(0, 120));
  return res;
}
function ema(arr, p) { const k = 2 / (p + 1); return arr.reduce((a, v, i) => i ? a + (v - a) * k : v, 0); }
async function countFills() {
  try {
    const o = await api('/v1/orders?limit=100');
    st.fills = (o.items || []).filter(x => x.status === 'filled' && (x.client_order_id || '').startsWith(`mf1.${COMMIT8}.`)).length;
  } catch (e) { console.log('fills check fail', e.message); }
}
function nyseOpen(now = new Date()) {
  const day = now.getUTCDay();
  if (day === 0 || day === 6) return false;
  if (now.getUTCMonth() === 0 && now.getUTCDate() === 1) return false; // New Year holiday
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  return mins >= 14 * 60 + 35 && mins <= 20 * 60 + 55; // 9:35-15:55 ET inside regular session
}

async function tick() {
  const acct = await api('/v1/account');
  const equity = +(acct.equity || acct.cash || 100000);
  const pos = await api('/v1/positions');
  const positions = pos.items || pos.positions || (Array.isArray(pos) ? pos : []);
  const held = {}; for (const p of positions) held[p.symbol] = +(p.qty || 0);
  const minsLeft = (DEADLINE - Date.now()) / 60000;
  await countFills();

  const btc = await indexPrice('btc');
  st.prices.push(btc); if (st.prices.length > 288) st.prices.shift();

  // --- guarantee leg: tiny ETH round trips until 16 tagged fills ---
  if (st.fills < 16 && Date.now() - st.lastGuarantee > (st.fills < 2 ? 600e3 : 3 * 3600e3) && minsLeft > 180) {
    try {
      if (!st.guaranteeSymbol) {
        const eth = await indexPrice('eth');
        st.guaranteeSymbol = await atmSymbol('ETH-USD', '2027-01-29', 'call', eth);
      }
      const sym = st.guaranteeSymbol;
      const q = await ticker(sym);
      if (q.spreadPct <= 0.045) {
        let side = st.guaranteeSide;
        if (side === 'sell' && (held[sym] || 0) < 0.1) side = 'buy';
        await order(sym, side, '0.1');
        st.guaranteeSide = side === 'buy' ? 'sell' : 'buy';
        st.lastGuarantee = Date.now();
      } else console.log('guarantee skip wide spread', sym, q.spreadPct.toFixed(3));
    } catch (e) { console.log('guarantee fail', e.message); }
  }

  // --- US leg: one SPY listed call inside a NYSE session ---
  if (!st.usDone && nyseOpen() && minsLeft > 240) {
    try {
      const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/SPY?interval=1m&range=1d', { headers: { 'User-Agent': 'Mozilla/5.0' } });
      const spy = +(await r.json()).chart.result[0].meta.regularMarketPrice;
      const sym = await atmSymbol('SPY', '2027-01-15', 'call', spy) || await atmSymbol('SPY', '2027-01-08', 'call', spy);
      if (sym) { await order(sym, 'buy', '1'); st.usSymbol = sym; st.usDone = true; }
    } catch (e) { console.log('us leg fail', e.message); }
  }
  if (st.usDone && st.usSymbol && (held[st.usSymbol] || 0) > 0 && nyseOpen() && minsLeft < 180) {
    try { await order(st.usSymbol, 'sell', String(held[st.usSymbol])); } catch (e) { console.log('us sell fail', e.message); }
  }

  // --- directional leg: EMA trend -> ATM BTC call/put, ~1% premium ---
  if (st.prices.length >= 24 && minsLeft > 120) {
    const fast = ema(st.prices.slice(-24), 12), slow = ema(st.prices, 48);
    const trend = (fast - slow) / slow;
    const want = trend > 0.0015 ? 'call' : trend < -0.0015 ? 'put' : null;
    try {
      if (want && want !== st.dirKind) {
        if (st.dirSymbol && (held[st.dirSymbol] || 0) > 0) await order(st.dirSymbol, 'sell', String(held[st.dirSymbol]));
        const sym = await atmSymbol('BTC-USD', '2027-01-29', want, btc);
        if (sym) {
          const q = await ticker(sym);
          if (q.spreadPct <= 0.045 && q.ask > 0) {
            const qty = Math.max(0.01, Math.round((equity * 0.01 / q.ask) * 100) / 100);
            await order(sym, 'buy', qty.toFixed(2));
            st.dirSymbol = sym; st.dirKind = want;
          }
        }
      }
    } catch (e) { console.log('directional fail', e.message); }
  }

  // --- flatten everything in the last 90 minutes (Deribit 24/7; the
  // US contract is sold in-session above, expiry is after the race) ---
  if (minsLeft < 90) {
    for (const p of positions) {
      if (+p.qty > 0 && p.venue === 'DERIBIT') {
        try { await order(p.symbol, 'sell', String(p.qty)); } catch (e) { console.log('flatten fail', p.symbol, e.message); }
      }
    }
    st.dirKind = null; st.dirSymbol = null;
  }

  save();
  console.log(new Date().toISOString(), 'heartbeat equity', equity.toFixed(2), 'fills', st.fills, 'orders', st.n, 'btc', btc.toFixed(0));
}

console.log('bot start options commit8', COMMIT8, 'deadline', new Date(DEADLINE).toISOString());
while (Date.now() < DEADLINE - 5 * 60000) {
  try { await tick(); } catch (e) { console.log('tick error', e.message); }
  await new Promise(s => setTimeout(s, 300000));
}
console.log('bot done options orders', st.n, 'fills', st.fills);
