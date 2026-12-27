// Dip Harvest Four — buy the washout, harvest in halves, slide the seat.
//
// Main signal (only one): washout depth. Each candidate is scored by how far
// its close sits below its own 36-bar high; a name still falling knife-fast
// (down more than 2% over the last 3 bars) has its score halved, because a
// dip that has not stopped falling is not a dip yet. Candidates are the
// high-beta end of the board — FARTCOIN, POPCAT, WIF, RAY, SOL — and the
// bot holds four seats, entered in two staggered pairs six bars apart so a
// single bad open cannot fill the whole book at the worst print.
//
// Risk gate (only one): a volatility gate. When the median absolute 1-bar
// move across the universe over the last 6 bars exceeds 1.8%, every new
// slice is halved and the rest stays in cash. The gate never picks names;
// it only sizes them.
//
// Sliding exit: a seat up 9% over cost sells half (the harvest); the
// remainder rides a 5.5% trailing exit off its peak close. A seat down 10%
// from cost is cut whole. Every 18 bars the weakest seat (lowest 12-bar
// return) slides out and the deepest fresh washout slides in next bar,
// with a 12-bar cooldown before a sold name can be re-bought. About four
// assets and about a dozen trades, per the hourly-SOL winner pattern.
//
// Deterministic paper trading only: no network, no randomness, no clock
// reads beyond the harness batch sequence. Fills happen at the next open
// in the house bars-replay sandbox; the replay flattens at the end.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const SEATS = 4;
const CANDIDATES = ['FARTCOIN', 'POPCAT', 'WIF', 'RAY', 'SOL'];
const HIGH_BARS = 36;
const KNIFE_BARS = 3;
const KNIFE_DROP = -0.02;
const STAGGER_BARS = 6;
const HARVEST_EVERY = 18;
const HARVEST_GAIN = 0.09;
const TRAIL_EXIT = 0.055;
const HARD_STOP = -0.1;
const COOLDOWN_BARS = 12;
const VOL_GATE = 0.018;
const FIRST_PAIR_WEIGHT = 0.27;
const SECOND_PAIR_WEIGHT = 0.22;
const REPLACEMENT_WEIGHT = 0.24;
const LAST_BUY_BAR = 64;
const MAX_SLIPPAGE_BPS = 10_000;

const closes = new Map<string, (number | null)[]>();
const peaks = new Map<string, number>();
const harvested = new Set<string>();
const cooldownUntil = new Map<string, number>();
let pendingBuys: string[] = [];
let scoredBars = 0;
let firstPairDone = false;
let secondPairDone = false;
let lastHarvestBar = 0;
let ordersSent = 0;

function price(state: BarsState, symbol: string): number | null {
  const raw = state.close(symbol);
  const meta = state.symbols.get(symbol);
  if (raw === null || meta === undefined) return null;
  return Number(raw) / 10 ** meta.price_scale;
}

function ret(symbol: string, bars: number): number | null {
  const h = closes.get(symbol);
  if (h === undefined || h.length <= bars) return null;
  const now = h[h.length - 1];
  const then = h[h.length - 1 - bars];
  if (now === null || now === undefined || then === null || then === undefined || then <= 0) return null;
  return now / then - 1;
}

/** Washout depth below the 36-bar high; halved while still knife-falling. */
function washout(symbol: string): number {
  const h = closes.get(symbol);
  if (h === undefined || h.length === 0) return Number.NEGATIVE_INFINITY;
  const now = h[h.length - 1];
  if (now === null || now === undefined || now <= 0) return Number.NEGATIVE_INFINITY;
  let high = 0;
  for (const c of h.slice(-HIGH_BARS)) {
    if (c !== null && c !== undefined && c > high) high = c;
  }
  if (high <= 0) return Number.NEGATIVE_INFINITY;
  let depth = 1 - now / high;
  const knife = ret(symbol, KNIFE_BARS);
  if (knife !== null && knife < KNIFE_DROP) depth /= 2;
  return depth;
}

/** Candidates deepest-washout first, skipping held and cooling-down names. */
function dipRanked(state: BarsState): string[] {
  // No fallback to the low-beta names: when every high-beta candidate is
  // held or cooling down, the seat sits in cash — in a board-wide washout
  // that idle cash is protection, not drag.
  return CANDIDATES.filter(
    (s) => price(state, s) !== null && !state.positions.has(s) && (cooldownUntil.get(s) ?? 0) <= scoredBars,
  ).sort((a, b) => washout(b) - washout(a));
}

/** Median absolute 1-bar move, last 6 bars, across the whole universe. */
function medianAbsMove(state: BarsState): number {
  const moves: number[] = [];
  for (const { symbol } of state.hello.symbols) {
    const h = closes.get(symbol) ?? [];
    for (let i = Math.max(1, h.length - 6); i < h.length; i += 1) {
      const a = h[i - 1];
      const b = h[i];
      if (a !== null && a !== undefined && b !== null && b !== undefined && a > 0) moves.push(Math.abs(b / a - 1));
    }
  }
  if (moves.length === 0) return 0;
  moves.sort((a, b) => a - b);
  return moves[Math.floor(moves.length / 2)]!;
}

function buys(state: BarsState, symbols: readonly string[], weightEach: number): BuyInput[] {
  const { caps, fees } = state.hello;
  const minNotional = BigInt(fees.min_notional_quote_units);
  const gated = medianAbsMove(state) > VOL_GATE;
  const weight = gated ? weightEach / 2 : weightEach;
  const orders: BuyInput[] = [];
  let cashLeft = state.cash;
  // Dust left by a partial fill must not block a seat forever.
  const realSeats = [...state.positions].filter(([s, p]) => state.value(s, p.qty) > state.equity / 1000n).length;
  const room = Math.min(SEATS, caps.max_open_positions) - realSeats;
  const incoming = symbols.filter((s) => !state.positions.has(s) && price(state, s) !== null).slice(0, Math.max(room, 0));
  for (const symbol of incoming) {
    let slice = (BigInt(Math.round(weight * 10_000)) * state.equity) / BPS;
    // A lone replacement seat redeploys the sale proceeds (92% of cash)
    // rather than shrinking to the nominal weight and stranding cash.
    if (incoming.length === 1 && state.positions.size > 0) {
      const redeploy = (state.cash * 92n) / 100n;
      if (redeploy > slice) slice = redeploy;
    }
    const byWeight = state.weightRoom(symbol);
    if (slice > byWeight) slice = byWeight;
    if (slice > cashLeft) slice = cashLeft;
    if (slice <= 0n || slice < minNotional) continue;
    cashLeft -= slice;
    ordersSent += 1;
    orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
    const p = price(state, symbol);
    if (p !== null) peaks.set(symbol, p);
    harvested.delete(symbol);
  }
  return orders.slice(0, caps.max_orders_per_bar);
}

function sellQty(state: BarsState, symbol: string, qty: bigint, whole: boolean): OrderInput | null {
  if (qty <= 0n) return null;
  ordersSent += 1;
  if (whole) {
    peaks.delete(symbol);
    harvested.delete(symbol);
    cooldownUntil.set(symbol, scoredBars + COOLDOWN_BARS);
  }
  return { side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

/** Gain of a held seat over its cost (fees included), at the latest close. */
function gainOverCost(state: BarsState, symbol: string): number | null {
  const pos = state.positions.get(symbol);
  if (pos === undefined || pos.cost <= 0n) return null;
  const value = state.value(symbol, pos.qty);
  return Number(value) / Number(pos.cost) - 1;
}

await runBars({
  onBatch(state) {
    for (const { symbol } of state.hello.symbols) {
      const h = closes.get(symbol) ?? [];
      h.push(price(state, symbol));
      closes.set(symbol, h);
    }
    if (state.warmingUp) return [];
    scoredBars += 1;

    for (const symbol of state.positions.keys()) {
      const p = price(state, symbol);
      if (p !== null && p > (peaks.get(symbol) ?? 0)) peaks.set(symbol, p);
    }

    // Replacement seat slides in once sale proceeds are in cash.
    if (pendingBuys.length > 0) {
      const orders = buys(state, pendingBuys, REPLACEMENT_WEIGHT);
      pendingBuys = [];
      if (orders.length > 0) return orders;
    }

    // Staggered entry: deepest two washouts now, next two six bars later.
    if (!firstPairDone) {
      firstPairDone = true;
      lastHarvestBar = scoredBars;
      const picks = dipRanked(state).slice(0, 2);
      const fallback = CANDIDATES.filter((s) => price(state, s) !== null).slice(0, 2);
      return buys(state, picks.length === 2 ? picks : fallback, FIRST_PAIR_WEIGHT);
    }
    if (!secondPairDone && scoredBars > STAGGER_BARS) {
      secondPairDone = true;
      const picks = dipRanked(state).slice(0, 2);
      if (picks.length > 0) return buys(state, picks, SECOND_PAIR_WEIGHT);
    }

    if (scoredBars > LAST_BUY_BAR) return [];

    // Exits first: hard stop, then harvest-half, then trailing remainder.
    for (const symbol of [...state.positions.keys()]) {
      const pos = state.positions.get(symbol)!;
      const gain = gainOverCost(state, symbol);
      if (gain !== null && gain <= HARD_STOP) {
        const order = sellQty(state, symbol, pos.qty, true);
        if (order !== null) {
          const next = dipRanked(state).filter((s) => s !== symbol)[0];
          if (next !== undefined) pendingBuys = [next];
          return [order];
        }
      }
      if (gain !== null && gain >= HARVEST_GAIN && !harvested.has(symbol)) {
        harvested.add(symbol);
        const order = sellQty(state, symbol, pos.qty / 2n, false);
        if (order !== null) return [order];
      }
      const p = price(state, symbol);
      const peak = peaks.get(symbol);
      if (harvested.has(symbol) && p !== null && peak !== undefined && peak > 0 && 1 - p / peak >= TRAIL_EXIT) {
        const order = sellQty(state, symbol, pos.qty, true);
        if (order !== null) {
          const next = dipRanked(state).filter((s) => s !== symbol)[0];
          if (next !== undefined) pendingBuys = [next];
          return [order];
        }
      }
    }

    // Scheduled seat slide: weakest 12-bar return out, deepest washout in.
    if (secondPairDone && scoredBars - lastHarvestBar >= HARVEST_EVERY && state.positions.size > 0) {
      const held = [...state.positions.keys()].sort((a, b) => (ret(a, 12) ?? 0) - (ret(b, 12) ?? 0));
      const weakest = held[0]!;
      const next = dipRanked(state)[0];
      const forced = scoredBars >= 54 && ordersSent < 8;
      if (next !== undefined && (forced || (ret(weakest, 12) ?? 0) < 0.02)) {
        const pos = state.positions.get(weakest)!;
        const order = sellQty(state, weakest, pos.qty, true);
        if (order !== null) {
          pendingBuys = [next];
          lastHarvestBar = scoredBars;
          return [order];
        }
      }
      lastHarvestBar = scoredBars - HARVEST_EVERY + 4; // re-check in 4 bars
    }
    return [];
  },
});
