// Trend rider for the 24h cbBTC race (make.fun btc-race-24h-20261130-0200).
//
// Wiring only: the strategy lives in strategy.ts. Each batch folds the fills
// first (so the entry price of a filled buy is known), then asks the rider
// for at most one order on the CBBTC bar that just closed. Diagnostics go to
// stderr; stdout carries replies only.
import { runBars, type Batch, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';
import { TrendRider } from './strategy.ts';

const SYMBOL = 'CBBTC';

const rider = new TrendRider();

function toOrder(decision: ReturnType<TrendRider['decide']>): OrderInput | null {
  if (decision === null) return null;
  if (decision.side === 'buy') {
    return { side: 'buy', symbol: SYMBOL, notional_quote_units: decision.notional, max_slippage_bps: decision.maxSlippageBps };
  }
  return { side: 'sell', symbol: SYMBOL, qty: decision.qty, max_slippage_bps: decision.maxSlippageBps };
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      console.error(
        `seq ${batch.seq}: ${fill.side} ${fill.client_id} ${fill.status}` +
          (fill.status === 'filled'
            ? ` price ${fill.price} qty ${fill.qty} notional ${fill.notional_quote_units} fee ${fill.fee_quote_units}`
            : ` (${fill.reason})`),
      );
      rider.noteFill({
        side: fill.side,
        status: fill.status,
        price: BigInt(fill.price),
        emptied: fill.side === 'sell' && !state.positions.has(SYMBOL),
        seq: batch.seq,
      });
    }
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const held = state.positions.get(SYMBOL);
    const decision = rider.decide({
      seq: batch.seq,
      close: BigInt(bar.c),
      cash: state.cash,
      qty: held?.qty ?? 0n,
      warmingUp: state.warmingUp,
    });
    const order = toOrder(decision);
    if (order === null) return [];
    if (order.side === 'buy' && order.notional_quote_units < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    if (order.side === 'sell') {
      // Defensive clamp: never ask to sell more than the position holds, so a
      // stale strategy value degrades to a full exit instead of a rejection.
      const heldQty = state.positions.get(SYMBOL)?.qty ?? 0n;
      if (BigInt(order.qty) > heldQty) order.qty = heldQty.toString();
      if (BigInt(order.qty) === 0n) return [];
    }
    return [order];
  },
  onDone(state: BarsState) {
    console.error(`done: final equity ${state.equity} quote units, ${rider.trades} filled trades`);
  },
});
