import { describe, expect, it } from "vitest";
import { computeRegimeTags } from "../regime";
import type { RegimeInputs } from "../regime";
import type {
  BasisState,
  FlowState,
  FlowWindow,
  FundingState,
  LiquidationState,
  OiState,
  OiWindow,
} from "../types";

const NOW = 1_798_238_400_000;

function flowWindow(over: Partial<FlowWindow> = {}): FlowWindow {
  return {
    ready: true,
    coverageSec: 900,
    windowSec: 900,
    buyBtc: 10,
    sellBtc: 8,
    deltaBtc: 2,
    buyUsd: 500_000,
    sellUsd: 400_000,
    deltaUsd: 100_000,
    deltaPct: 20,
    ...over,
  };
}

function oiWindow(over: Partial<OiWindow> = {}): OiWindow {
  return { ready: true, windowSec: 900, spanSec: 900, deltaBtc: 350, deltaPct: 0.5, ...over };
}

function makeOi(deltaPct: number, ready = true): OiState {
  const warming: OiWindow = { ready: false, windowSec: 60, spanSec: null, deltaBtc: null, deltaPct: null };
  return {
    source: "Bybit BTCUSDT open interest",
    healthSource: "bybit",
    ts: NOW,
    openInterestBtc: 71_000,
    openInterestUsd: 3_500_000_000,
    price: 49_300,
    windows: {
      "1m": { ...warming, windowSec: 60 },
      "5m": { ...warming, windowSec: 300 },
      "15m": oiWindow({ deltaPct, ready }),
      "1h": { ...warming, windowSec: 3600 },
    },
  };
}

function makeFunding(ratePct: number): FundingState {
  return {
    source: "Bybit BTCUSDT",
    healthSource: "bybit",
    ts: NOW,
    ratePct,
    nextFundingTime: NOW + 3600_000,
    intervalHours: 8,
  };
}

function makeBasis(pct: number, abs: number): BasisState {
  return {
    spot: 49_300,
    spotSource: "Coinbase BTC-USD spot mid",
    perpMark: 49_300 + abs,
    perpSource: "Bybit BTCUSDT mark",
    abs,
    pct,
    ts: NOW,
  };
}

function makeFlow(deltaPct: number, ready = true): FlowState {
  const other = flowWindow({ ready: false, windowSec: 60, coverageSec: 20, deltaPct: -5 });
  return {
    source: "Binance USD-M perp aggTrade",
    healthSource: "binance",
    ts: NOW,
    observedSince: NOW - 900_000,
    windows: {
      "1m": { ...other },
      "5m": { ...other, windowSec: 300 },
      "15m": flowWindow({ ready, deltaPct }),
    },
    tradeCount: 100,
    cvdBtc: 2,
    cvdUsd: 100_000,
  };
}

function makeLiq(longUsd5m: number, shortUsd5m: number, ts: number | null = NOW): LiquidationState {
  const total = longUsd5m + shortUsd5m;
  return {
    observed: true,
    coverageNote: "partial samples",
    sources: ["Binance forceOrder", "Bybit allLiquidation"],
    ts,
    recent: [],
    longUsd5m,
    shortUsd5m,
    longUsd1h: longUsd5m,
    shortUsd1h: shortUsd5m,
    longCount1h: 1,
    shortCount1h: 1,
  };
}

function inputs(over: Partial<RegimeInputs> = {}): RegimeInputs {
  return {
    now: NOW,
    priceChangePct15m: null,
    oi: null,
    oiFresh: false,
    funding: null,
    fundingFresh: false,
    basis: null,
    basisFresh: false,
    flow: null,
    flowFresh: false,
    liquidations: null,
    liquidationsFresh: false,
    mt5Spread: 0,
    ...over,
  };
}

describe("computeRegimeTags", () => {
  it("returns no tags without fresh inputs", () => {
    expect(computeRegimeTags(inputs())).toEqual([]);
    // Present data marked stale must not produce tags.
    const stale = computeRegimeTags(
      inputs({
        priceChangePct15m: 1,
        oi: makeOi(1),
        funding: makeFunding(0.1),
        basis: makeBasis(0.5, 250),
        flow: makeFlow(50),
        liquidations: makeLiq(9_000_000, 9_000_000),
        mt5Spread: 0.01,
        fundingFresh: false,
        basisFresh: false,
        flowFresh: false,
        liquidationsFresh: false,
      }),
    );
    expect(stale).toEqual([]);
  });

  describe("OI vs price (15m)", () => {
    const withOi = (deltaPct: number, pricePct: number) =>
      computeRegimeTags(inputs({ oiFresh: true, oi: makeOi(deltaPct), priceChangePct15m: pricePct }));

    it("tags OI ↑ + Price ↑", () => {
      const tags = withOi(0.5, 0.3);
      expect(tags).toHaveLength(1);
      const t = tags[0]!;
      expect(t.key).toBe("oi_up_price_up");
      expect(t.label).toBe("OI ↑ + Price ↑");
      expect(t.tone).toBe("up");
      expect(t.detail).toContain("OI +0.50%");
      expect(t.detail).toContain("price +0.30%");
      expect(t.inputs.oiDeltaPct15m).toBe(0.5);
      expect(t.inputs.priceDeltaPct15m).toBe(0.3);
      expect(t.inputs.spanSec).toBe(900);
      expect(t.ts).toBe(NOW);
    });

    it("tags the other sign combinations", () => {
      expect(withOi(0.5, -0.3)[0]).toMatchObject({ key: "oi_up_price_down", tone: "down" });
      expect(withOi(-0.5, 0.3)[0]).toMatchObject({ key: "oi_down_price_up", tone: "neutral" });
      expect(withOi(-0.5, -0.3)[0]).toMatchObject({ key: "oi_down_price_down", tone: "down" });
    });

    it("tags OI moves with a flat price", () => {
      expect(withOi(0.5, 0.1)[0]).toMatchObject({ key: "oi_up_price_flat", tone: "neutral" });
      expect(withOi(0.5, -0.1)[0]).toMatchObject({ key: "oi_up_price_flat", tone: "neutral" });
      expect(withOi(-0.5, 0.1)[0]).toMatchObject({ key: "oi_down_price_flat", tone: "neutral" });
    });

    it("applies thresholds at the boundary", () => {
      expect(withOi(0.2, 0.15)[0]?.key).toBe("oi_up_price_up");
      expect(withOi(0.199, 0.3)).toEqual([]); // OI below threshold, price alone is not tagged
      expect(withOi(0.2, 0.149)[0]?.key).toBe("oi_up_price_flat");
      expect(withOi(-0.2, -0.15)[0]?.key).toBe("oi_down_price_down");
    });

    it("requires a ready 15m window and a measured price change", () => {
      const notReady = computeRegimeTags(
        inputs({ oiFresh: true, oi: makeOi(1, false), priceChangePct15m: 1 }),
      );
      expect(notReady).toEqual([]);
      const noPrice = computeRegimeTags(inputs({ oiFresh: true, oi: makeOi(1), priceChangePct15m: null }));
      expect(noPrice).toEqual([]);
    });
  });

  describe("funding", () => {
    const withFunding = (ratePct: number) =>
      computeRegimeTags(inputs({ fundingFresh: true, funding: makeFunding(ratePct) }));

    it("tags elevated funding at or above +0.03%", () => {
      const tags = withFunding(0.03);
      expect(tags).toHaveLength(1);
      expect(tags[0]).toMatchObject({ key: "funding_elevated", tone: "caution" });
      expect(tags[0]?.label).toBe("Funding elevated +");
      expect(tags[0]?.inputs.fundingRatePct).toBe(0.03);
      expect(withFunding(0.0299)).toEqual([]);
    });

    it("tags negative funding at or below -0.01%", () => {
      const tags = withFunding(-0.01);
      expect(tags[0]).toMatchObject({ key: "funding_negative", tone: "caution" });
      expect(tags[0]?.label).toBe("Funding negative");
      expect(withFunding(-0.0099)).toEqual([]);
    });

    it("leaves ordinary funding untagged", () => {
      expect(withFunding(0.01)).toEqual([]);
      expect(withFunding(0)).toEqual([]);
    });
  });

  describe("perp basis vs Coinbase spot", () => {
    const withBasis = (pct: number, abs: number) =>
      computeRegimeTags(inputs({ basisFresh: true, basis: makeBasis(pct, abs) }));

    it("tags a premium at or above +0.10%", () => {
      const tags = withBasis(0.1, 42);
      expect(tags[0]).toMatchObject({ key: "perp_premium", tone: "up", label: "Perp premium +" });
      expect(tags[0]?.inputs).toMatchObject({ basisPct: 0.1, basisUsd: 42 });
    });

    it("tags a discount at or below -0.10%", () => {
      const tags = withBasis(-0.1, -42);
      expect(tags[0]).toMatchObject({ key: "perp_discount", tone: "down" });
    });

    it("does not tag a small basis", () => {
      expect(withBasis(0.099, 30)).toEqual([]);
      expect(withBasis(0.01, 5)).toEqual([]);
    });
  });

  describe("aggressive taker flow skew (15m)", () => {
    const withFlow = (deltaPct: number, ready = true) =>
      computeRegimeTags(inputs({ flowFresh: true, flow: makeFlow(deltaPct, ready) }));

    it("tags buy skew at or above +15%", () => {
      const tags = withFlow(15);
      expect(tags[0]).toMatchObject({ key: "flow_buy_skew", tone: "up", label: "Taker buy skew (15m)" });
      expect(tags[0]?.inputs.deltaPct15m).toBe(15);
      expect(tags[0]?.detail).toContain("buy 10.00 / sell 8.00 BTC");
    });

    it("tags sell skew at or below -15%", () => {
      expect(withFlow(-15)[0]).toMatchObject({ key: "flow_sell_skew", tone: "down" });
    });

    it("does not tag smaller skews or unready windows", () => {
      expect(withFlow(14.9)).toEqual([]);
      expect(withFlow(-14.9)).toEqual([]);
      expect(withFlow(30, false)).toEqual([]);
    });
  });

  describe("observed liquidation spike (5m)", () => {
    const withLiq = (longUsd: number, shortUsd: number, ts: number | null = NOW) =>
      computeRegimeTags(
        inputs({ liquidationsFresh: true, liquidations: makeLiq(longUsd, shortUsd, ts) }),
      );

    it("tags totals at or above $5M observed in 5m", () => {
      const tags = withLiq(3_000_000, 2_000_000);
      expect(tags).toHaveLength(1);
      expect(tags[0]).toMatchObject({ key: "liq_spike", tone: "caution" });
      expect(tags[0]?.label).toBe("Liquidation spike (observed)");
      expect(tags[0]?.detail).toContain("$5.00M in 5m");
      expect(tags[0]?.detail).toContain("longs $3.00M / shorts $2.00M");
      expect(tags[0]?.inputs).toMatchObject({ longUsd5m: 3_000_000, shortUsd5m: 2_000_000 });
    });

    it("does not tag below the threshold or without observed events", () => {
      expect(withLiq(2_500_000, 2_499_999)).toEqual([]);
      expect(withLiq(9_000_000, 0, null)).toEqual([]); // no observed event timestamp
    });
  });

  describe("basis vs manual MT5 spread", () => {
    it("tags when |basis| exceeds a configured positive spread", () => {
      const tags = computeRegimeTags(
        inputs({ basisFresh: true, basis: makeBasis(0.016, 8), mt5Spread: 5 }),
      );
      expect(tags[0]).toMatchObject({ key: "basis_gt_spread", tone: "caution" });
      expect(tags[0]?.detail).toContain("$8.0 > configured MT5 spread $5.00");
      expect(tags[0]?.inputs).toMatchObject({ basisUsd: 8, mt5Spread: 5 });
    });

    it("does not tag when spread is 0 (disabled) or basis is within the spread", () => {
      const basis = makeBasis(0.016, 8);
      expect(computeRegimeTags(inputs({ basisFresh: true, basis, mt5Spread: 0 }))).toEqual([]);
      expect(computeRegimeTags(inputs({ basisFresh: true, basis, mt5Spread: 8 }))).toEqual([]);
      expect(computeRegimeTags(inputs({ basisFresh: true, basis, mt5Spread: 9.5 }))).toEqual([]);
      expect(computeRegimeTags(inputs({ basisFresh: true, basis, mt5Spread: 7.5 }))[0]?.key).toBe(
        "basis_gt_spread",
      );
    });

    it("also tags a negative basis larger than the spread", () => {
      const tags = computeRegimeTags(
        inputs({ basisFresh: true, basis: makeBasis(-0.02, -10), mt5Spread: 5 }),
      );
      expect(tags[0]?.key).toBe("basis_gt_spread");
      expect(tags[0]?.detail).toContain("$10.0");
    });
  });

  it("emits several independent tags together, each auditable", () => {
    const tags = computeRegimeTags(
      inputs({
        priceChangePct15m: 0.4,
        oi: makeOi(0.5),
        oiFresh: true,
        funding: makeFunding(0.05),
        fundingFresh: true,
        basis: makeBasis(0.2, 98),
        basisFresh: true,
        flow: makeFlow(25),
        flowFresh: true,
        liquidations: makeLiq(6_000_000, 1_000_000),
        liquidationsFresh: true,
        mt5Spread: 30,
      }),
    );
    expect(tags.map((t) => t.key)).toEqual([
      "oi_up_price_up",
      "funding_elevated",
      "perp_premium",
      "flow_buy_skew",
      "liq_spike",
      "basis_gt_spread",
    ]);
    for (const t of tags) {
      expect(t.rule.length).toBeGreaterThan(5);
      expect(Object.keys(t.inputs).length).toBeGreaterThan(0);
      // Tags describe data; none is phrased as an instruction.
      expect(t.label).not.toMatch(/\b(buy now|sell now|go long|go short)\b/i);
    }
  });
});
