// Trend rider for the 24h cbBTC race: one patient round trip per trend.
//
// Idea, from the dev board's top entries: the window's money sits in one or two
// sustained moves, not in scalping. Enter only when the close breaks above its
// trailing 30-bar high by 20 bps and the next bar's close confirms the break
// (two consecutive breakout closes filter one-bar noise spikes). Ride the move
// with a 100 bps trailing stop, bank half at +300 bps, and cap a loss at
// -300 bps. After a full exit, wait 60 bars before the next entry so a whipsaw
// cannot chain. If the window stays flat and nothing ever triggers, relax the
// entry late (bar 1300) and buy outright at bar 1400 so the entry still meets
// the race guardrail of at least one filled trade.
//
// All comparisons are exact integer ratios of the bar closes, so the same bars
// always give the same orders. No clock, no environment, no randomness.

export const LOOKBACK_BARS = 30;
export const ENTRY_BPS = 20;
export const TAKE_PROFIT_BPS = 300;
export const TRAIL_BPS = 100;
export const STOP_BPS = 300;
export const COOLDOWN_BARS = 60;
export const RELAX_SEQ = 1300;
export const FORCE_SEQ = 1400;
export const LAST_SEQ = 1439;
export const MAX_SLIPPAGE_BPS = 100;

const BPS = 10_000n;

export interface DecideInput {
  seq: number;
  close: bigint;
  cash: bigint;
  qty: bigint;
  warmingUp?: boolean;
}

export interface FillNote {
  side: 'buy' | 'sell';
  status: 'filled' | 'rejected';
  price: bigint;
  emptied?: boolean;
  seq?: number;
}

export type Decision =
  | { side: 'buy'; notional: bigint; maxSlippageBps: number }
  | { side: 'sell'; qty: bigint; maxSlippageBps: number }
  | null;

export class TrendRider {
  /** Closes seen so far, oldest first, capped at LOOKBACK_BARS. */
  #closes: bigint[] = [];
  #prevBreakout = false;
  #entryPrice: bigint | null = null;
  #peak: bigint | null = null;
  #tookProfit = false;
  #trades = 0;
  #lastExitSeq = -10_000;
  #seq = -1;

  get trades(): number {
    return this.#trades;
  }

  decide(input: DecideInput): Decision {
    const { seq, close, cash, qty } = input;
    this.#seq = seq;
    const prevHigh = this.#closes.length >= LOOKBACK_BARS ? maxOf(this.#closes) : null;
    const threshold = this.#trades === 0 && seq >= RELAX_SEQ ? 0n : BigInt(ENTRY_BPS);
    const breakout = prevHigh !== null && close * BPS > prevHigh * (BPS + threshold);

    let order: Decision = null;
    if (qty === 0n) {
      if (!input.warmingUp && seq < LAST_SEQ) {
        if (this.#trades === 0 && seq >= FORCE_SEQ) {
          order = { side: 'buy', notional: cash, maxSlippageBps: MAX_SLIPPAGE_BPS };
        } else if (breakout && this.#prevBreakout && seq - this.#lastExitSeq >= COOLDOWN_BARS && cash > 0n) {
          order = { side: 'buy', notional: cash, maxSlippageBps: MAX_SLIPPAGE_BPS };
        }
      }
      this.#prevBreakout = breakout;
    } else {
      this.#prevBreakout = false;
      if (this.#entryPrice !== null) {
        if (this.#peak === null || close > this.#peak) this.#peak = close;
        if (!this.#tookProfit && close * BPS >= this.#entryPrice * (BPS + BigInt(TAKE_PROFIT_BPS))) {
          this.#tookProfit = true;
          order = { side: 'sell', qty: qty / 2n, maxSlippageBps: MAX_SLIPPAGE_BPS };
        } else if (
          (this.#peak !== null && close * BPS < this.#peak * (BPS - BigInt(TRAIL_BPS))) ||
          close * BPS < this.#entryPrice * (BPS - BigInt(STOP_BPS))
        ) {
          order = { side: 'sell', qty, maxSlippageBps: MAX_SLIPPAGE_BPS };
        }
      }
    }

    this.#closes.push(close);
    if (this.#closes.length > LOOKBACK_BARS) this.#closes.shift();
    return order;
  }

  noteFill(fill: FillNote): void {
    if (fill.status !== 'filled') return;
    this.#trades++;
    if (fill.side === 'buy') {
      this.#entryPrice = fill.price;
      this.#peak = fill.price;
      this.#tookProfit = false;
    } else if (fill.emptied) {
      this.#entryPrice = null;
      this.#peak = null;
      this.#tookProfit = false;
      this.#lastExitSeq = fill.seq ?? this.#seq;
    }
  }
}

function maxOf(values: readonly bigint[]): bigint {
  let m = values[0]!;
  for (const v of values) if (v > m) m = v;
  return m;
}
