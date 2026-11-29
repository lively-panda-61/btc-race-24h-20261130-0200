import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TrendRider } from '../strategy.ts';

// Closes are price units (bigint). One unit = 0.00001 USDC per BTC at price_scale 5,
// but the strategy only compares ratios, so the tests use plain integers.
const P = (x: number): bigint => BigInt(Math.round(x * 100));

function flat(n: number, price = 10000): bigint[] {
  return Array.from({ length: n }, () => P(price));
}

/** Drive the rider over a close series. Returns the decisions per bar. */
function drive(rider: TrendRider, closes: bigint[], startSeq = 0) {
  let cash = 1_000_000_000n;
  let qty = 0n;
  let entryPrice: bigint | null = null;
  const decisions: unknown[] = [];
  closes.forEach((close, k) => {
    const seq = startSeq + k;
    const d = rider.decide({ seq, close, cash, qty });
    decisions.push(d);
    if (d?.side === 'buy') {
      const notional = d.notional;
      qty = (notional * 100000000n) / close; // qty_scale 8, price_scale 5
      cash -= notional;
      rider.noteFill({ side: 'buy', status: 'filled', price: close });
      entryPrice = close;
    } else if (d?.side === 'sell') {
      cash += (d.qty * close) / 100000000n;
      qty -= d.qty;
      rider.noteFill({ side: 'sell', status: 'filled', price: close, emptied: qty === 0n });
      if (qty === 0n) entryPrice = null;
    }
    void entryPrice;
  });
  return { decisions, cash, qty };
}

describe('breakout entry', () => {
  it('sends nothing on flat bars', () => {
    const r = new TrendRider();
    const { decisions } = drive(r, flat(60));
    assert.equal(decisions.filter(Boolean).length, 0);
  });

  it('needs two consecutive breakout closes before buying', () => {
    const r = new TrendRider();
    const closes = [...flat(40), P(10000), P(10250), P(10500)];
    // bar 40: close 10000, no breakout. bar 41: 10250 breaks the 30-bar high (10000) by 250bps.
    // bar 42: 10500 breaks the new 30-bar high (10250) by 244bps: the confirmation.
    const { decisions } = drive(r, closes);
    assert.equal(decisions[41], null); // first breakout close alone: no order
    assert.notEqual(decisions[42], null); // second consecutive breakout close: buy
    assert.equal(decisions[42]?.side, 'buy');
  });

  it('does not buy when the breakout does not confirm on the next bar', () => {
    const r = new TrendRider();
    const closes = [...flat(40), P(10000), P(10250), P(10050)];
    const { decisions } = drive(r, closes);
    assert.equal(decisions.filter(Boolean).length, 0);
  });

  it('buys the full cash balance', () => {
    const r = new TrendRider();
    const closes = [...flat(40), P(10000), P(10250), P(10500)];
    const { decisions, cash } = drive(r, closes);
    assert.equal(decisions[42]?.notional, 1_000_000_000n);
    assert.equal(cash, 0n);
  });

  it('ignores a breakout below the 20 bps threshold', () => {
    const r = new TrendRider();
    const closes = [...flat(40), P(10000), P(10010), P(10015)];
    const { decisions } = drive(r, closes);
    assert.equal(decisions.filter(Boolean).length, 0);
  });
});

describe('exits', () => {
  function entered(): { r: TrendRider; qty: bigint } {
    const r = new TrendRider();
    const { qty } = drive(r, [...flat(40), P(10000), P(10250), P(10500)]);
    return { r, qty };
  }

  it('sells half at +300 bps from the entry fill', () => {
    const { r, qty } = entered();
    // entry fill price was 10500 (the close of the deciding bar, used as fill price in the driver).
    const d = r.decide({ seq: 43, close: P(10820), cash: 0n, qty }); // +305 bps over 10500
    assert.equal(d?.side, 'sell');
    assert.equal(d?.qty, qty / 2n);
  });

  it('does not take profit below +300 bps', () => {
    const { r, qty } = entered();
    const d = r.decide({ seq: 43, close: P(10700), cash: 0n, qty }); // +190 bps
    assert.equal(d, null);
  });

  it('sells everything on a 100 bps trailing stop from the peak', () => {
    const { r, qty } = entered();
    r.decide({ seq: 43, close: P(11000), cash: 0n, qty }); // new peak
    const d = r.decide({ seq: 44, close: P(10889), cash: 0n, qty }); // -101 bps from peak
    assert.equal(d?.side, 'sell');
    assert.equal(d?.qty, qty);
  });

  it('holds through a 91 bps pullback from the peak', () => {
    const { r, qty } = entered();
    r.decide({ seq: 43, close: P(11000), cash: 0n, qty });
    const d = r.decide({ seq: 44, close: P(10900), cash: 0n, qty }); // -91 bps
    assert.equal(d, null);
  });

  it('sells everything on a 300 bps hard stop below the entry', () => {
    const { r, qty } = entered();
    const d = r.decide({ seq: 43, close: P(10180), cash: 0n, qty }); // -305 bps under 10500
    assert.equal(d?.side, 'sell');
    assert.equal(d?.qty, qty);
  });
});

describe('warm-up, cooldown and late window', () => {
  it('sends no orders while warming up but still builds history', () => {
    const r = new TrendRider();
    const closes = [...flat(40), P(10000), P(10250), P(10500)];
    closes.forEach((close, k) => {
      const d = r.decide({ seq: k, close, cash: 1_000_000_000n, qty: 0n, warmingUp: k < 43 });
      if (k < 43) assert.equal(d, null);
    });
    // After warm-up ends the history is seeded; a fresh confirmed breakout buys.
    // Bar 43 is no breakout (10510 < 10500 * 1.002), so it resets the confirmation.
    const d1 = r.decide({ seq: 43, close: P(10510), cash: 1_000_000_000n, qty: 0n });
    assert.equal(d1, null);
    const d2 = r.decide({ seq: 44, close: P(10800), cash: 1_000_000_000n, qty: 0n });
    assert.equal(d2, null); // first breakout close after warm-up
    const d3 = r.decide({ seq: 45, close: P(10900), cash: 1_000_000_000n, qty: 0n });
    assert.equal(d3?.side, 'buy'); // confirmation
  });

  it('waits 60 bars after a full exit before re-entering', () => {
    const r = new TrendRider();
    let cash = 1_000_000_000n;
    let qty = 0n;
    const step = (seq: number, close: bigint) => {
      const d = r.decide({ seq, close, cash, qty });
      if (d?.side === 'buy') {
        qty = (d.notional * 100000000n) / close;
        cash -= d.notional;
        r.noteFill({ side: 'buy', status: 'filled', price: close });
      } else if (d?.side === 'sell') {
        cash += (d.qty * close) / 100000000n;
        qty -= d.qty;
        r.noteFill({ side: 'sell', status: 'filled', price: close, emptied: qty === 0n });
      }
      return d;
    };
    [...flat(40), P(10000), P(10250), P(10500)].forEach((c, k) => step(k, c));
    assert.ok(qty > 0n);
    step(43, P(11000)); // peak
    const exit = step(44, P(10889)); // trailing stop
    assert.equal(exit?.side, 'sell');
    assert.equal(qty, 0n);
    // Fresh breakout 10 bars later must not buy (cooldown and no confirmation yet).
    const d = step(54, P(11200));
    assert.equal(d, null);
    // Flat bars for the rest of the cooldown, then a fresh confirmed breakout.
    for (let s = 55; s <= 104; s++) step(s, P(11000));
    const d1 = step(105, P(11300));
    assert.equal(d1, null); // first breakout close
    const d2 = step(106, P(11400));
    assert.equal(d2?.side, 'buy'); // confirmation, cooldown over
  });

  it('relaxes the entry after bar 1300 when it never traded', () => {
    const r = new TrendRider();
    const closes = flat(1302);
    closes.forEach((close, k) => r.decide({ seq: k, close, cash: 1_000_000_000n, qty: 0n }));
    // Tiny new high (1 bp) at bar 1302, confirmed at 1303.
    const d1 = r.decide({ seq: 1302, close: P(10001), cash: 1_000_000_000n, qty: 0n });
    assert.equal(d1, null);
    const d2 = r.decide({ seq: 1303, close: P(10002), cash: 1_000_000_000n, qty: 0n });
    assert.equal(d2?.side, 'buy');
  });

  it('buys unconditionally at bar 1400 when it never traded', () => {
    const r = new TrendRider();
    const closes = flat(1400);
    closes.forEach((close, k) => r.decide({ seq: k, close, cash: 1_000_000_000n, qty: 0n }));
    const d = r.decide({ seq: 1400, close: P(10000), cash: 1_000_000_000n, qty: 0n });
    assert.equal(d?.side, 'buy');
    assert.equal(d?.notional, 1_000_000_000n);
  });

  it('does not force a late buy when it already traded', () => {
    const r = new TrendRider();
    const { decisions } = drive(r, [...flat(40), P(10000), P(10250), P(10500)]);
    assert.ok(decisions.some(Boolean));
    // Holding, price above the entry and below the take-profit: no exit, no forced buy at 1400.
    const d = r.decide({ seq: 1400, close: P(10600), cash: 0n, qty: 1000n });
    assert.equal(d, null);
  });

  it('sends nothing on the last bar', () => {
    const r = new TrendRider();
    const d = r.decide({ seq: 1439, close: P(10000), cash: 1_000_000_000n, qty: 0n });
    assert.equal(d, null);
  });
});

describe('determinism', () => {
  it('replays the same closes to the same decisions', () => {
    const closes = [...flat(40), P(10000), P(10250), P(10260), P(11000), P(10890), P(10900)];
    const a = drive(new TrendRider(), closes).decisions;
    const b = drive(new TrendRider(), closes).decisions;
    assert.deepEqual(a, b);
  });
});
