// Counterpunch — a pump.fun replay bot for make.fun's six-hour best-PnL race.
//
// The race (agent-fun/replay/v2): the harness sends one hello, then a batch per
// slot carrying that slot's pump.fun events, marks and fills; the bot answers
// each batch with orders that fill two slots later against the bonding curve
// shifted by its own flow. Capital is 10 SOL of paper money. Buys are capped at
// 1% of a curve's real SOL reserve per reply, at most 5 positions may be open,
// curve fees run about 125 bps a side plus a 105,000-lamport tx fee per order,
// and about 2% of orders fail seeded. The bar: a round trip buying at least
// 0.01 SOL on each of at least 20 mints and max drawdown at most 50%; ranking
// is net PnL, and only a net above 0 takes a prize.
//
// Design, measured on the kit's dev window (1,222 coins, 35 completions) with
// an integer-exact simulator of the harness fill math, scored on four fresh
// 6-hour folds: raw momentum continuation earns nothing after fees, launch
// sniping is bimodal, and buying strength at highs loses to adverse fills.
// What pays is the survivor dip bounce: a curve holding at least 20 SOL of
// real reserve, 18-40% under its 1500-slot high, still above its price of
// 1000 slots ago, whose creator has never sold and whose last trades show
// buyers stepping back in. Those bounces average +3.6% gross inside 200 slots
// and fade by 1000, so the bot buys 0.25 SOL, adds up to three 0.15 SOL
// tranches while the dip holds, banks half at +10%, and exits on a -6% stop,
// a 10% trail, or 350 slots; a position whose curve reaches 30 SOL of real
// reserve switches to ride exits (15% trail, 1500-slot hold) so a bounce that
// runs toward completion is ridden, not capped. Every other leg tried
// (momentum, breakout, launch sniper, graduation ride, V-bottom) lowered the
// fold mean and was cut.
//
// The guardrail is carried by a probe engine: until 22 mints hold a counted
// round trip, the bot round-trips 0.012 SOL on liquid curves (real reserve at
// least 8 SOL, no recent creator sell) paced to finish inside 90 minutes,
// selling each probe on the first batch after its buy fills. Probe drag
// measured about 0.015 SOL a window. A drawdown halt stops new mains at 10%
// under peak equity and flattens at 18%, holding the 50% cap with a wide
// margin; entries stop 33 minutes before the six-hour mark and the book sells
// down in the last 10 minutes, timed by event block time.
//
// Measured (simulator, 3 failed-tx draws averaged): fold mean +0.0256 SOL,
// worst fold -0.0465, max drawdown 0.7%, guardrail met in every fold; the kit
// pilots score -9.50, -3.77 and -0.53 SOL on the full dev window. Kit
// grade-local (full dev window): valid, L1 reproduced, net -0.0270 SOL,
// drawdown 0.41%, compliant at 22 counted mints. All price
// and money math is integer (BigInt): prices compare by cross-multiplication
// of virtual reserves, values are constant-product liquidation quotes net of
// fees. Deterministic: batches and integer arithmetic only — no clock, no
// randomness, no environment, no network, no files.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const BPS = 10_000n;
const MIN_TRIP_BUY = 10_000_000n; // 0.01 SOL: a round trip counts at or above this

// Dip leg.
const DIP_MIN_RQ = 20_000_000_000n; // 20 SOL real reserve: proven survivors only
const DIP_DD_MIN_BPS = 1800;
const DIP_DD_MAX_BPS = 4000;
const DIP_HIGH_WINDOW = 1500;
const DIP_MIN_AGE = 600;
const DIP_STAKE = 250_000_000n;
const DIP_ADD = 150_000_000n;
const DIP_MAX_STAKE = 700_000_000n;
const DIP_MAX_ADDS = 3;
const DIP_TP_BPS = 1000;
const DIP_SL_BPS = 600;
const DIP_TRAIL_ARM_BPS = 800;
const DIP_TRAIL_BPS = 1000;
const DIP_MAX_HOLD = 350;
const DIP_SLIP_BPS = 800;
const DIP_MAX_OPEN = 2;
const TP1_BPS = 1000; // bank half here, then a breakeven floor guards the rest
const TP1_PART_BPS = 5000;
const RIDE_RQ = 30_000_000_000n; // at this reserve a dip position rides instead
const RIDE_SL_BPS = 1000;
const RIDE_TRAIL_ARM_BPS = 1000;
const RIDE_TRAIL_BPS = 1500;
const RIDE_MAX_HOLD = 1500;
const UPTREND_WINDOW = 1000;
const MIN_LIFETIME_BUYERS = 15;

// Shared risk and guardrail settings.
const MAX_MAINS = 4;
const MAX_EXPOSURE = 2_200_000_000n;
const CASH_RESERVE = 500_000_000n;
const MIN_MAIN_BUY = 40_000_000n;
const HALT_BPS = 9000; // stop new mains at 90% of peak equity
const FLATTEN_BPS = 8200; // sell everything at 82% of peak equity
const COOLDOWN = 400;
const MAX_ENTRIES_PER_MINT = 2;
const PROBE_STAKE = 12_000_000n; // 0.012 SOL: paid amount clears the 0.01 floor
const PROBE_TARGET = 22; // counted mints to reach (bar is 20)
const PROBE_MIN_RQ = 8_000_000_000n;
const PROBE_PACE_SECS = 5400;
const ENDGAME_NO_ENTRY_SECS = 19800;
const ENDGAME_SELL_SECS = 21000;
const TAPE_KEEP = 260;
const TAPE_PRUNE_AT = 6000;

interface Tr { slot: number; buy: boolean; sol: bigint; user: string; vq: bigint; vt: bigint; rq: bigint }
interface Tape {
  created: number | null; creator: string | null; trades: Tr[];
  devSoldSlot: number; entries: number; coolUntil: number; lastTradeSlot: number;
  feeBps: bigint; buyersAll: Set<string>;
}
type Leg = 'dip' | 'probe';
interface Held {
  leg: Leg; openedSlot: number; invested: bigint; buyTx: bigint; adds: number;
  peakValue: bigint; lastValue: bigint; exiting: boolean; sellTries: number;
  lastSellSlot: number; entryVq: bigint; entryVt: bigint; tookTp1: boolean; sellShrink: number;
}

function gainBps(vq: bigint, vt: bigint, vq0: bigint, vt0: bigint): number {
  if (vt === 0n || vq0 === 0n) return 0;
  return Number((vq * vt0 * BPS) / (vt * vq0)) - 10000;
}
function priceGe(vq: bigint, vt: bigint, vq0: bigint, vt0: bigint): boolean {
  return vq * vt0 >= vq0 * vt;
}

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();
const tripBought = new Map<Pubkey, bigint>();
const counted = new Set<Pubkey>();
let firstTime: number | null = null;
let lastTime: number | null = null;
let peakEquity: bigint | null = null;
let halted = false;
let flattened = false;

function tapeOf(mint: Pubkey): Tape {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { created: null, creator: null, trades: [], devSoldSlot: -1, entries: 0, coolUntil: -1, lastTradeSlot: -1, feeBps: 125n, buyersAll: new Set() };
    tapes.set(mint, t);
  }
  return t;
}

function reservesOf(state: BotState, batch: Batch, mint: Pubkey): { vq: bigint; vt: bigint; rq: bigint } | null {
  const mk = batch.marks.find((m) => m.mint === mint);
  if (mk !== undefined) return { vq: BigInt(mk.virtual_quote_reserves), vt: BigInt(mk.virtual_token_reserves), rq: BigInt(mk.real_quote_reserves) };
  const curve = state.curves.get(mint);
  if (curve !== undefined) return { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves, rq: curve.real_quote_reserves };
  return null;
}

/** Net SOL a sale of `tokens` would pay now, curve and tx fees deducted; 0 in writeoff territory. */
function liquidation(state: BotState, batch: Batch, mint: Pubkey, tokens: bigint): bigint {
  const r = reservesOf(state, batch, mint);
  if (r === null || r.vt + tokens === 0n) return 0n;
  let q = (tokens * r.vq) / (r.vt + tokens);
  if (q > r.rq) q = r.rq;
  const feeBps = tapeOf(mint).feeBps;
  const proceeds = q - (q * feeBps + BPS - 1n) / BPS;
  const net = proceeds - state.txFeeLamports();
  return net > 0n ? net : 0n;
}

/** Largest sale whose quote fits the real reserve (the harness rejects bigger sells), with margin. */
function sellAmount(state: BotState, batch: Batch, mint: Pubkey, tokens: bigint, shrink: number): bigint {
  const r = reservesOf(state, batch, mint);
  if (r === null) return tokens;
  let amt = tokens;
  const q = (tokens * r.vq) / (r.vt + tokens);
  if (q > r.rq && r.vq > r.rq) {
    const maxT = (r.rq * r.vt) / (r.vq - r.rq);
    amt = (maxT * 98n) / 100n;
  }
  if (shrink > 0) amt = amt / BigInt(2 ** Math.min(shrink, 4));
  return amt > 0n ? amt : 0n;
}

function windowNet(t: Tape, now: number, w: number): { net: bigint; buys: number; buyers: number } {
  let net = 0n; let buys = 0; const users = new Set<string>();
  for (const tr of t.trades) {
    if (tr.slot <= now - w) continue;
    net += tr.buy ? tr.sol : -tr.sol;
    if (tr.buy) { buys++; users.add(tr.user); }
  }
  return { net, buys, buyers: users.size };
}

function highIn(t: Tape, now: number, w: number): { hiVq: bigint; hiVt: bigint; hiRq: bigint } {
  let hiVq = 0n; let hiVt = 1n; let hiRq = 0n;
  for (const tr of t.trades) {
    if (tr.slot <= now - w) continue;
    if (priceGe(tr.vq, tr.vt, hiVq, hiVt)) { hiVq = tr.vq; hiVt = tr.vt; hiRq = tr.rq; }
  }
  return { hiVq, hiVt, hiRq };
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    const touched: Pubkey[] = [];
    const touchedSet = new Set<Pubkey>();
    const devSoldNow = new Set<Pubkey>();

    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'buy' && !f.client_id.startsWith('_')) {
        tripBought.set(f.mint, (tripBought.get(f.mint) ?? 0n) + BigInt(f.quote_lamports));
        const h = held.get(f.mint);
        if (h !== undefined) h.buyTx += BigInt(f.tx_fee_lamports);
      }
      if (f.status === 'rejected' && f.side === 'sell' && f.reason === 'max_order_size') {
        const h = held.get(f.mint);
        if (h !== undefined) h.sellShrink++;
      }
      if (f.status === 'failed' && f.side === 'buy') {
        const h = held.get(f.mint);
        if (h !== undefined && !state.positions.has(f.mint)) {
          let pendingBuy = false;
          for (const po of state.pending.values()) if (po.order.mint === f.mint && po.order.side === 'buy') pendingBuy = true;
          if (!pendingBuy) { held.delete(f.mint); const t = tapeOf(f.mint); if (t.entries > 0) t.entries--; }
        }
      }
    }
    // A mint whose position closed with nothing pending completes its round trip.
    for (const mint of [...tripBought.keys()]) {
      if (state.positions.has(mint)) continue;
      let pending = false;
      for (const po of state.pending.values()) if (po.order.mint === mint) pending = true;
      if (!pending) {
        if ((tripBought.get(mint) ?? 0n) >= MIN_TRIP_BUY) counted.add(mint);
        tripBought.delete(mint);
        if (held.delete(mint)) tapeOf(mint).coolUntil = now + COOLDOWN;
      }
    }

    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        const t = tapeOf(e.mint); t.created = e.slot; t.creator = e.creator; t.lastTradeSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        const t = tapeOf(e.mint);
        const fb = BigInt(e.fee_basis_points) + BigInt(e.creator_fee_basis_points);
        if (fb > 0n && fb <= 1000n) t.feeBps = fb;
        t.trades.push({ slot: e.slot, buy: e.is_buy, sol: BigInt(e.sol_amount), user: e.user, vq: BigInt(e.virtual_quote_reserves), vt: BigInt(e.virtual_token_reserves), rq: BigInt(e.real_quote_reserves) });
        if (t.trades.length > TAPE_KEEP) t.trades.splice(0, t.trades.length - TAPE_KEEP);
        t.lastTradeSlot = e.slot;
        if (e.is_buy) t.buyersAll.add(e.user);
        if (!e.is_buy && t.creator !== null && e.user === t.creator) { t.devSoldSlot = e.slot; devSoldNow.add(e.mint); }
        if (!touchedSet.has(e.mint)) { touchedSet.add(e.mint); touched.push(e.mint); }
      }
    }
    // Bound memory on dense windows: drop tapes of long-dead mints we do not hold.
    if (tapes.size > TAPE_PRUNE_AT) {
      let pruned = 0;
      for (const [mint, t] of tapes) {
        if (pruned >= 500) break;
        if (!held.has(mint) && !state.positions.has(mint) && now - t.lastTradeSlot > 8000) { tapes.delete(mint); pruned++; }
      }
    }

    const elapsed = firstTime !== null && lastTime !== null ? lastTime - firstTime : 0;
    const tx = state.txFeeLamports();
    const cap = state.hello.caps.max_orders_per_batch;
    const orders: OrderInput[] = [];
    const pendingMints = new Set<Pubkey>();
    const pendingSell = new Set<Pubkey>();
    for (const po of state.pending.values()) { pendingMints.add(po.order.mint); if (po.order.side === 'sell') pendingSell.add(po.order.mint); }

    let equity = state.cash;
    const values = new Map<Pubkey, bigint>();
    for (const [mint, pos] of state.positions) { const v = liquidation(state, batch, mint, pos.token_amount); values.set(mint, v); equity += v; }
    if (peakEquity === null || equity > peakEquity) peakEquity = equity;
    if (!flattened && peakEquity > 0n && equity * BPS <= peakEquity * BigInt(FLATTEN_BPS)) flattened = true;
    if (!halted && peakEquity > 0n && equity * BPS <= peakEquity * BigInt(HALT_BPS)) halted = true;

    const endgameNoEntry = elapsed >= ENDGAME_NO_ENTRY_SECS;
    const endgameSell = elapsed >= ENDGAME_SELL_SECS;

    // Exits first, in mint order.
    for (const mint of [...state.positions.keys()].sort()) {
      if (orders.length >= cap) break;
      const pos = state.positions.get(mint)!;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      let h = held.get(mint);
      if (h === undefined) {
        h = { leg: 'probe', openedSlot: now, invested: pos.cost_lamports, buyTx: tx, adds: 0, peakValue: 0n, lastValue: 0n, exiting: false, sellTries: 0, lastSellSlot: -1, entryVq: curve.virtual_quote_reserves, entryVt: curve.virtual_token_reserves, tookTp1: false, sellShrink: 0 };
        held.set(mint, h);
      }
      const value = values.get(mint) ?? 0n;
      if (value > h.peakValue) h.peakValue = value;
      h.lastValue = value;
      const basis = pos.cost_lamports + h.buyTx;
      const gain = basis > 0n ? Number((value * BPS) / basis) - 10000 : 0;
      const rq = curve.real_quote_reserves;

      if (!h.tookTp1 && h.leg === 'dip' && gain >= TP1_BPS && !pendingSell.has(mint) && value > 0n && orders.length < cap) {
        const part = (pos.token_amount * BigInt(TP1_PART_BPS)) / BPS;
        if (part > 0n && part < pos.token_amount) {
          const amt = sellAmount(state, batch, mint, part, h.sellShrink);
          if (amt > 0n) {
            orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10_000 });
            h.tookTp1 = true; h.peakValue = value; h.lastSellSlot = now; h.sellTries++;
            pendingSell.add(mint); pendingMints.add(mint);
            continue;
          }
        }
      }

      let exit = false;
      if (h.leg === 'probe' || flattened || endgameSell) exit = true;
      else if (h.tookTp1 && gain <= 0) exit = true;
      else if (rq >= RIDE_RQ) {
        if (gain <= -RIDE_SL_BPS) exit = true;
        else if (h.peakValue * BPS >= basis * BigInt(10000 + RIDE_TRAIL_ARM_BPS) && value * BPS <= h.peakValue * BigInt(10000 - RIDE_TRAIL_BPS)) exit = true;
        else if (now - h.openedSlot >= RIDE_MAX_HOLD) exit = true;
        else if (devSoldNow.has(mint)) exit = true;
      } else {
        if (gain >= DIP_TP_BPS) exit = true;
        else if (gain <= -DIP_SL_BPS) exit = true;
        else if (h.peakValue * BPS >= basis * BigInt(10000 + DIP_TRAIL_ARM_BPS) && value * BPS <= h.peakValue * BigInt(10000 - DIP_TRAIL_BPS)) exit = true;
        else if (now - h.openedSlot >= DIP_MAX_HOLD) exit = true;
        else if (devSoldNow.has(mint)) exit = true;
      }
      if (!exit) continue;
      if (value <= 0n) { h.exiting = true; continue; }
      if (pendingSell.has(mint)) continue;
      if (h.exiting && h.sellTries >= 3 && now - h.lastSellSlot < 3) continue;
      const amt = sellAmount(state, batch, mint, pos.token_amount, h.sellShrink);
      if (amt <= 0n) continue;
      orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10_000 });
      h.exiting = true; h.sellTries++; h.lastSellSlot = now;
      pendingSell.add(mint); pendingMints.add(mint);
    }

    // Entries.
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let openCount = state.committedPositionCount();
    let exposure = 0n;
    let dipOpen = 0; let probeOpen = 0;
    for (const h of held.values()) { exposure += h.invested; if (h.leg === 'dip') dipOpen++; else probeOpen++; }

    const tryBuy = (mint: Pubkey, want: bigint, slip: number, leg: Leg): boolean => {
      if (orders.length >= cap) return false;
      const capBuy = (state.maxBuyLamports(mint) * 95n) / 100n;
      let amount = want < capBuy ? want : capBuy;
      const room = free - tx - CASH_RESERVE;
      if (amount > room) amount = room;
      if (leg === 'dip' && amount < MIN_MAIN_BUY) return false;
      if (leg === 'probe' && amount < MIN_TRIP_BUY + 1_000_000n) return false;
      if (amount <= 0n) return false;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: slip });
      free -= amount + tx;
      exposure += amount;
      pendingMints.add(mint);
      const curve = state.curves.get(mint)!;
      const existing = held.get(mint);
      if (existing === undefined) {
        held.set(mint, { leg, openedSlot: now, invested: amount, buyTx: 0n, adds: 0, peakValue: 0n, lastValue: 0n, exiting: false, sellTries: 0, lastSellSlot: -1, entryVq: curve.virtual_quote_reserves, entryVt: curve.virtual_token_reserves, tookTp1: false, sellShrink: 0 });
        openCount++;
      } else { existing.invested += amount; existing.adds++; }
      return true;
    };

    if (!halted && !flattened && !endgameNoEntry) {
      // Dip adds: more tranches while the dip holds near the first entry.
      for (const mint of touched) {
        if (orders.length >= cap) break;
        const h = held.get(mint);
        if (h === undefined || h.leg !== 'dip' || h.exiting || pendingMints.has(mint)) continue;
        if (!state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (h.adds >= DIP_MAX_ADDS || h.invested >= DIP_MAX_STAKE || now - h.openedSlot < 30) continue;
        const drift = Math.abs(gainBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, h.entryVq, h.entryVt));
        if (drift > 400) continue;
        if (windowNet(tapeOf(mint), now, 30).net < 0n) continue;
        const want = DIP_ADD < DIP_MAX_STAKE - h.invested ? DIP_ADD : DIP_MAX_STAKE - h.invested;
        tryBuy(mint, want, DIP_SLIP_BPS, 'dip');
      }
      // New dip entries.
      for (const mint of touched) {
        if (orders.length >= cap) break;
        if (openCount >= state.hello.caps.max_open_positions) break;
        if (dipOpen >= DIP_MAX_OPEN || dipOpen >= MAX_MAINS) break;
        if (held.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const t = tapeOf(mint);
        if (t.created === null || now - t.created < DIP_MIN_AGE) continue;
        if (now < t.coolUntil || t.entries >= MAX_ENTRIES_PER_MINT) continue;
        if (t.devSoldSlot > 0) continue; // creator sold at any point: coin is abandoned
        if (t.buyersAll.size < MIN_LIFETIME_BUYERS) continue;
        if (exposure >= MAX_EXPOSURE) break;
        const rq = curve.real_quote_reserves;
        if (rq < DIP_MIN_RQ) continue;
        const { hiVq, hiVt, hiRq } = highIn(t, now, DIP_HIGH_WINDOW);
        if (hiVq === 0n || hiRq < DIP_MIN_RQ) continue;
        const dd = -gainBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, hiVq, hiVt);
        if (dd < DIP_DD_MIN_BPS || dd > DIP_DD_MAX_BPS) continue;
        let past: Tr | undefined;
        for (const tr of t.trades) { if (tr.slot <= now - UPTREND_WINDOW) past = tr; else break; }
        if (past === undefined || !priceGe(curve.virtual_quote_reserves, curve.virtual_token_reserves, past.vq, past.vt)) continue;
        const last3 = t.trades.slice(-3);
        if (last3.length < 3 || !priceGe(last3[2]!.vq, last3[2]!.vt, last3[0]!.vq, last3[0]!.vt)) continue;
        const last6 = t.trades.slice(-6);
        if (last6.length < 6) continue;
        let buys = 0; let net = 0n;
        for (const tr of last6) { if (tr.buy) { buys++; net += tr.sol; } else net -= tr.sol; }
        const last = t.trades[t.trades.length - 1];
        if (buys < 3 || net < 0n || last === undefined || !last.buy) continue;
        if (tryBuy(mint, DIP_STAKE, DIP_SLIP_BPS, 'dip')) { dipOpen++; t.entries++; }
      }
    }

    // Guardrail probes: finish the 20-mint round-trip bar early, cheaply.
    const paceDue = counted.size < Math.ceil(PROBE_TARGET * Math.min(1, elapsed / PROBE_PACE_SECS));
    if (counted.size < PROBE_TARGET && (paceDue || elapsed >= PROBE_PACE_SECS) && !endgameSell) {
      for (const mint of touched) {
        if (orders.length >= cap || probeOpen >= 2) break;
        if (openCount >= state.hello.caps.max_open_positions) break;
        if (held.has(mint) || pendingMints.has(mint) || state.positions.has(mint) || counted.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < PROBE_MIN_RQ) continue;
        const t = tapeOf(mint);
        if (t.devSoldSlot > 0 && now - t.devSoldSlot < 100) continue;
        if (windowNet(t, now, 20).net < -200_000_000n) continue;
        if (tryBuy(mint, PROBE_STAKE, 3000, 'probe')) probeOpen++;
      }
    }
    return orders;
  },
});
