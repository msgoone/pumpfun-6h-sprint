// Pump.fun 6h Paper Sprint entry: confirmed momentum, fast exit, hard guardrails.
//
// Idea in one line: never snipe a launch. Wait until a coin proves real demand
// (price up double digits over a few minutes, many distinct buyers, buy flow
// dominating sell flow, creator not dumping), take a small liquidity-capped
// position, and leave quickly: +25% take-profit, -10% hard stop, trailing stop
// once in profit, time stop, stale stop, creator-sell exit.
//
// Guardrails this is built around: at least 20 distinct coins round-tripped
// at >= 0.01 SOL inside a 6-hour final window, max drawdown far under 50%,
// net PnL above zero after fees. Entry pace targets ~5 coins/hour (cap 40);
// if pace falls behind, evidence thresholds and stake relax in tiers so the
// 20-coin bar is still met. One entry per coin, ever. Fully deterministic:
// decisions come only from hello/batch/fills, never clock, env, or random.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// ---- strategy constants (tuned on the kit dev window, see README) ----
const P = {
  // entry evidence, strict tier
  minRise3m: 0.10, // price +10% over trailing 3 minutes
  maxRise3m: 0.85, // not vertical
  minReserveSol: 4, // real SOL reserve band: liquid but not already huge
  maxReserveSol: 45,
  minTrades: 25,
  minBuyers: 20,
  minFlow: 1.8, // buy count / sell count over trailing 3 minutes
  minRecentTrades: 16, // trades in trailing 3 minutes
  // sizing
  stakeSol: 0.4,
  minStakeSol: 0.05,
  maxPositions: 4, // harness cap is 5; keep one slot of headroom
  // exits
  takeProfit: 0.25,
  hardStop: -0.1,
  trailArm: 0.25,
  trailGiveback: 0.1,
  timeStopSec: 40 * 60,
  maxHoldSec: 60 * 60,
  staleSec: 6 * 60,
  // pacing / risk
  targetPerHour: 5,
  maxEntries: 40,
  ddHalfStake: 0.05,
  ddQuarterStake: 0.1,
  killDd: 0.15,
};

interface Tick {
  t: number; // event timestamp, seconds
  price: number; // virtual quote / virtual token, SOL per token unit
  buy: boolean;
  user: string;
}

interface Coin {
  creator: string;
  createdAt: number;
  ticks: Tick[];
  buyers: Set<string>;
  trades: number;
  creatorSold: boolean;
  lastTradeAt: number;
  entered: boolean;
}

interface Held {
  entryAt: number; // batch time when buy was decided
  entryPrice: number;
  peakPrice: number;
  lastTradeAt: number;
  selling: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
let startAt = -1;
let nowAt = -1;
let enteredCount = 0;
let peakEquity = 0;
let killed = false;

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken <= 0n) return 0;
  return Number(vQuote) / Number(vToken);
}

function coinFor(mint: string, creator: string, t: number): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      creator,
      createdAt: t,
      ticks: [],
      buyers: new Set(),
      trades: 0,
      creatorSold: false,
      lastTradeAt: t,
      entered: false,
    };
    coins.set(mint, c);
  }
  return c;
}

function equitySol(state: BotState): number {
  let eq = Number(state.cash) / SOL;
  for (const [mint, pos] of state.positions) {
    const curve = state.curves.get(mint);
    if (curve) eq += Number(pos.token_amount) * priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) / SOL * SOL / SOL;
  }
  return eq;
}

function drawdown(state: BotState): number {
  const eq = equitySol(state);
  if (eq > peakEquity) peakEquity = eq;
  if (peakEquity <= 0) return 0;
  return (peakEquity - eq) / peakEquity;
}

// Evidence check at a given looseness tier (0 strict, 1, 2 relaxed).
function qualifies(c: Coin, reserveSol: number, tier: number): boolean {
  if (c.entered || c.creatorSold) return false;
  if (reserveSol < P.minReserveSol || reserveSol > P.maxReserveSol) return false;
  const minTrades = [P.minTrades, 18, 12][tier];
  const minBuyers = [P.minBuyers, 14, 9][tier];
  const minFlow = [P.minFlow, 1.5, 1.25][tier];
  const minRecent = [P.minRecentTrades, 12, 8][tier];
  const minRise = [P.minRise3m, 0.07, 0.04][tier];
  if (c.trades < minTrades || c.buyers.size < minBuyers) return false;
  const cutoff = nowAt - 180;
  let buys = 0;
  let sells = 0;
  let firstPrice = 0;
  let lastPrice = 0;
  for (const tick of c.ticks) {
    if (tick.t < cutoff) continue;
    if (firstPrice === 0) firstPrice = tick.price;
    lastPrice = tick.price;
    if (tick.buy) buys++;
    else sells++;
  }
  const recent = buys + sells;
  if (recent < minRecent || firstPrice <= 0 || lastPrice <= 0) return false;
  const rise = lastPrice / firstPrice - 1;
  if (rise < minRise || rise > P.maxRise3m) return false;
  if (buys / Math.max(1, sells) < minFlow) return false;
  if (nowAt - c.lastTradeAt > 90) return false; // still actively trading
  return true;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];

  // Ingest events into per-coin evidence.
  for (const e of batch.events) {
    const t = Number(e.event === 'CompleteEvent' ? e.timestamp : e.timestamp);
    if (startAt < 0) startAt = t;
    if (t > nowAt) nowAt = t;
    if (e.event === 'CreateEvent') {
      coinFor(e.mint, e.creator, t);
    } else if (e.event === 'TradeEvent') {
      const c = coinFor(e.mint, e.creator, t);
      c.trades++;
      c.lastTradeAt = t;
      if (e.is_buy) c.buyers.add(e.user);
      if (!e.is_buy && e.user === c.creator) c.creatorSold = true;
      c.ticks.push({
        t,
        price: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        buy: e.is_buy,
        user: e.user,
      });
      // Keep only the trailing 10 minutes of ticks, bounded memory.
      while (c.ticks.length > 0 && c.ticks[0].t < t - 600) c.ticks.shift();
      const h = held.get(e.mint);
      if (h) h.lastTradeAt = t;
    }
  }
  if (nowAt < 0) return orders;

  // Sync held map with actual positions; drop closed ones.
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint)) held.delete(mint);
  }

  const dd = drawdown(state);
  if (dd >= P.killDd) killed = true;

  // ---- exits first ----
  for (const [mint, pos] of state.positions) {
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    let h = held.get(mint);
    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (!h) {
      // Position appeared without our record (fill timing): adopt it now.
      h = { entryAt: nowAt, entryPrice: price, peakPrice: price, lastTradeAt: nowAt, selling: false };
      held.set(mint, h);
    }
    if (price > h.peakPrice) h.peakPrice = price;
    if (h.selling) continue;
    const pnl = h.entryPrice > 0 ? price / h.entryPrice - 1 : 0;
    const fromPeak = h.peakPrice > 0 ? price / h.peakPrice - 1 : 0;
    const age = nowAt - h.entryAt;
    const c = coins.get(mint);
    const creatorDumped = c !== undefined && c.creatorSold;
    const stale = nowAt - h.lastTradeAt > P.staleSec;
    const shouldSell =
      pnl >= P.takeProfit ||
      pnl <= P.hardStop ||
      (pnl >= P.trailArm && fromPeak <= -P.trailGiveback) ||
      age >= P.maxHoldSec ||
      (age >= P.timeStopSec && pnl < 0.1) ||
      stale ||
      creatorDumped;
    if (shouldSell && pos.token_amount > 0n) {
      h.selling = true;
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: 3000,
      });
    }
  }

  // ---- entries ----
  if (killed || enteredCount >= P.maxEntries) return orders;
  if (state.committedPositionCount() >= P.maxPositions) return orders;
  const elapsedHours = Math.max(0, (nowAt - startAt) / 3600);
  const desired = Math.min(P.maxEntries, Math.floor(elapsedHours * P.targetPerHour) + 2);
  const deficit = desired - enteredCount;
  const tier = deficit >= 5 ? 2 : deficit >= 2 ? 1 : 0;
  // On the strict tier, still allow entries ahead of pace only if evidence is
  // full-strength; tiers only loosen, they never block a strict qualifier.
  let stake = P.stakeSol * [1, 0.75, 0.5][tier];
  if (dd >= P.ddQuarterStake) stake *= 0.25;
  else if (dd >= P.ddHalfStake) stake *= 0.5;

  // Candidates from this batch's traded mints, best recent rise first.
  const seen = new Set<string>();
  const candidates: { mint: string; reserveSol: number }[] = [];
  for (const e of batch.events) {
    if (e.event !== 'TradeEvent' || seen.has(e.mint)) continue;
    seen.add(e.mint);
    if (state.positions.has(e.mint) || held.has(e.mint)) continue;
    const curve = state.curves.get(e.mint);
    if (!curve || curve.complete) continue;
    candidates.push({ mint: e.mint, reserveSol: Number(curve.real_quote_reserves) / SOL });
  }
  for (const cand of candidates) {
    if (orders.length >= 8) break;
    if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= P.maxPositions) break;
    const c = coins.get(cand.mint);
    if (!c || !qualifies(c, cand.reserveSol, tier)) continue;
    const capLamports = state.maxBuyLamports(cand.mint);
    let lamports = BigInt(Math.floor(stake * SOL));
    if (lamports > capLamports) lamports = capLamports;
    const free = state.freeCashLamports();
    if (lamports > free / 2n) lamports = free / 2n;
    if (lamports < BigInt(Math.floor(P.minStakeSol * SOL))) continue;
    c.entered = true;
    enteredCount++;
    const curve = state.curves.get(cand.mint);
    held.set(cand.mint, {
      entryAt: nowAt,
      entryPrice: curve ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0,
      peakPrice: curve ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0,
      lastTradeAt: nowAt,
      selling: false,
    });
    orders.push({
      side: 'buy',
      mint: cand.mint,
      quote_lamports: lamports,
      max_slippage_bps: 1500,
    });
  }
  return orders;
}

await runBot({ onBatch });
