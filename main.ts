// TIDE RIDER — a cbBTC trend-riding bot for make.fun's 24h BTC race.
//
// The lesson of this market is written in its fee schedule: every fill pays
// 4 bps of fee, 2 bps of modelled slippage and constant-product impact
// against the pool's depth, so a round trip costs a tenth of a percent
// before the price moves at all. Bots that trade every wiggle donate their
// stake to the pool. Tide Rider therefore trades like the tide, not the
// waves: it waits for a confirmed, hours-long trend, rides it with most of
// the account, and leaves on a confirmed break — a handful of trades a day.
//
// Rules (per symbol, evaluated on each bar's close; orders fill at the next
// bar's open):
//   Indicators: EMA(30) and EMA(150) over closes, and 60-bar momentum.
//   Entry, while flat and past the post-exit cooldown: EMA(30) above
//     EMA(150), momentum above +0.08%, and the close above EMA(30). Buy
//     95% of equity (never past the position-weight cap).
//   Exit, the whole position, on the first of:
//     - trend break: EMA(30) below EMA(150) and momentum below -0.12%;
//     - hard stop: the close 3% under the position's average cost — but
//       once the position has run 2.5% into profit, the stop rises to just
//       above breakeven, so a proven winner can no longer round-trip into
//       a loser after fees;
//     - trailing lock-in: after running at least 1% into profit, the close
//       3.5% under the highest close since entry.
//   A refused exit is simply re-decided on the next bar, because every rule
//   reads current state, not a remembered signal.
// Deterministic by construction: float64 + - * / only, no clock, no
// randomness, no I/O beyond the protocol wire (the vendored shim owns it).

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const FAST_SPAN = 30;
const SLOW_SPAN = 150;
const MOMENTUM_BARS = 60;
const ENTRY_MOMENTUM = 0.0008;
const EXIT_MOMENTUM = -0.0012;
const STAKE_FRACTION = 0.95;
const HARD_STOP = 0.97;
const BREAKEVEN_ARM = 1.025;
const BREAKEVEN_FLOOR = 1.001;
const TRAIL_ARM = 1.01;
const TRAIL_DROP = 0.965;
const COOLDOWN_BARS = 45;
const MAX_SLIPPAGE_BPS = 100;
const MAX_IMPACT_BPS = 60n;

interface SymbolState {
  closes: number[];
  emaFast: number | null;
  emaSlow: number | null;
  peakSinceEntry: number;
  barsSinceExit: number;
}

const states = new Map<string, SymbolState>();

function symbolState(symbol: string): SymbolState {
  let s = states.get(symbol);
  if (s === undefined) {
    s = { closes: [], emaFast: null, emaSlow: null, peakSinceEntry: 0, barsSinceExit: COOLDOWN_BARS };
    states.set(symbol, s);
  }
  return s;
}

/** One EMA step: seed with the plain mean of the first `span` closes, then move 2/(span+1) toward each new close. */
function emaStep(prev: number | null, closes: number[], span: number): number | null {
  if (closes.length < span) return null;
  if (prev === null) {
    let sum = 0;
    for (let i = closes.length - span; i < closes.length; i++) sum += closes[i]!;
    return sum / span;
  }
  const k = 2 / (span + 1);
  return closes[closes.length - 1]! * k + prev * (1 - k);
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  if (state.warmingUp) {
    // Warm-up bars only feed the indicators; the replay refuses their orders.
    for (const bar of batch.bars) {
      const s = symbolState(bar.symbol);
      s.closes.push(Number(bar.c));
      s.emaFast = emaStep(s.emaFast, s.closes, FAST_SPAN);
      s.emaSlow = emaStep(s.emaSlow, s.closes, SLOW_SPAN);
    }
    return orders;
  }

  const caps = state.hello.caps;
  for (const bar of batch.bars) {
    const symbol = bar.symbol;
    const s = symbolState(symbol);
    const close = Number(bar.c);
    s.closes.push(close);
    if (s.closes.length > SLOW_SPAN + MOMENTUM_BARS + 8) s.closes.splice(0, s.closes.length - (SLOW_SPAN + MOMENTUM_BARS + 8));
    s.emaFast = emaStep(s.emaFast, s.closes, FAST_SPAN);
    s.emaSlow = emaStep(s.emaSlow, s.closes, SLOW_SPAN);
    s.barsSinceExit++;

    if (s.emaFast === null || s.emaSlow === null || s.closes.length <= MOMENTUM_BARS) continue;
    const momentum = close / s.closes[s.closes.length - 1 - MOMENTUM_BARS]! - 1;
    const held = state.positions.get(symbol);

    if (held !== undefined && held.qty > 0n) {
      if (close > s.peakSinceEntry) s.peakSinceEntry = close;
      const entryRaw = entryPriceRaw(state, symbol, held.qty, held.cost);
      const trendBreak = s.emaFast < s.emaSlow && momentum < EXIT_MOMENTUM;
      const stopLevel = entryRaw > 0 && s.peakSinceEntry >= entryRaw * BREAKEVEN_ARM
        ? entryRaw * BREAKEVEN_FLOOR
        : entryRaw * HARD_STOP;
      const hardStop = entryRaw > 0 && close <= stopLevel;
      const trailing = entryRaw > 0 && s.peakSinceEntry >= entryRaw * TRAIL_ARM && close <= s.peakSinceEntry * TRAIL_DROP;
      if (trendBreak || hardStop || trailing) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        s.barsSinceExit = 0;
        s.peakSinceEntry = 0;
      }
      continue;
    }

    // Flat: look for a confirmed trend to ride.
    if (s.barsSinceExit < COOLDOWN_BARS) continue;
    const trending = s.emaFast > s.emaSlow && momentum > ENTRY_MOMENTUM && close > s.emaFast;
    if (!trending) continue;
    let stake = (state.equity * BigInt(Math.round(STAKE_FRACTION * 10000))) / 10000n;
    const weightCap = (state.equity * BigInt(caps.max_weight_bps)) / 10000n;
    if (stake > weightCap) stake = weightCap;
    if (stake > state.cash) stake = state.cash;
    if (stake <= 0n) continue;
    const impact = state.impactBps(symbol, stake);
    if (impact !== null && impact > MAX_IMPACT_BPS) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: stake, max_slippage_bps: MAX_SLIPPAGE_BPS });
    s.peakSinceEntry = close;
  }
  return orders.slice(0, state.hello.caps.max_orders_per_bar);
}

/**
 * The position's average entry price in raw price units (the same scale as
 * a bar's close): cost_quote_units bought qty units, so
 * price = cost / qty * 10^(qty_scale + price_scale - quote_scale)... kept in
 * float64 like every other indicator here.
 */
function entryPriceRaw(state: BarsState, symbol: string, qty: bigint, cost: bigint): number {
  const sym = state.symbols.get(symbol);
  if (sym === undefined || qty <= 0n) return 0;
  const quoteScale = state.hello.capital.quote_scale;
  return (Number(cost) / Number(qty)) * 10 ** (sym.qty_scale + sym.price_scale - quoteScale);
}

await runBars({ onBatch });
