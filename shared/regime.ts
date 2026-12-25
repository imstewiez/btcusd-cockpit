import { REGIME_THRESHOLDS as T } from "./thresholds";
import type {
  BasisState,
  FlowState,
  FundingState,
  LiquidationState,
  OiState,
  RegimeTag,
  RegimeTone,
} from "./types";

export interface RegimeInputs {
  now: number;
  /** Price change over the last 15m in percent (spot reference). */
  priceChangePct15m: number | null;
  oi: OiState | null;
  oiFresh: boolean;
  funding: FundingState | null;
  fundingFresh: boolean;
  basis: BasisState | null;
  basisFresh: boolean;
  flow: FlowState | null;
  flowFresh: boolean;
  liquidations: LiquidationState | null;
  /** True when at least one liquidation source is live. */
  liquidationsFresh: boolean;
  /** Manual MT5 spread setting in USD; 0 disables the spread/basis tag. */
  mt5Spread: number;
}

const n2 = (v: number): number => Math.round(v * 100) / 100;
const pct = (v: number | null | undefined): string => (v === null || v === undefined ? "n/a" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`);
const usd = (v: number): string =>
  v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(2)}M` : v >= 1_000 ? `$${(v / 1_000).toFixed(1)}k` : `$${v.toFixed(0)}`;

function tag(
  now: number,
  key: string,
  label: string,
  tone: RegimeTone,
  detail: string,
  rule: string,
  inputs: Record<string, string | number | null>,
): RegimeTag {
  return { key, label, tone, detail, rule, inputs, ts: now };
}

/**
 * Factual, threshold-based regime tags. Pure function: no side effects, no
 * direction recommendations, no tags from stale inputs. Every tag exposes the
 * exact rule and inputs so the operator can audit why it appeared.
 */
export function computeRegimeTags(input: RegimeInputs): RegimeTag[] {
  const tags: RegimeTag[] = [];
  const { now, priceChangePct15m, oi, funding, basis, flow, liquidations } = input;

  // 1. Open interest vs price (15m)
  if (input.oiFresh && oi && priceChangePct15m !== null) {
    const w = oi.windows["15m"];
    if (w.ready && w.deltaPct !== null) {
      const dOi = w.deltaPct;
      const dPx = priceChangePct15m;
      const oiUp = dOi >= T.oiChangePct15m;
      const oiDown = dOi <= -T.oiChangePct15m;
      const pxUp = dPx >= T.priceChangePct15m;
      const pxDown = dPx <= -T.priceChangePct15m;
      const inputs = {
        oiDeltaPct15m: n2(dOi),
        priceDeltaPct15m: n2(dPx),
        oiSource: oi.source,
        spanSec: Math.round(w.spanSec ?? 0),
      };
      if (oiUp && pxUp) {
        tags.push(
          tag(now, "oi_up_price_up", "OI ↑ + Price ↑", "up", `OI ${pct(dOi)} · price ${pct(dPx)} (15m)`, "OI Δ15m ≥ +0.20% and price Δ15m ≥ +0.15%", inputs),
        );
      } else if (oiUp && pxDown) {
        tags.push(
          tag(now, "oi_up_price_down", "OI ↑ + Price ↓", "down", `OI ${pct(dOi)} · price ${pct(dPx)} (15m)`, "OI Δ15m ≥ +0.20% and price Δ15m ≤ -0.15%", inputs),
        );
      } else if (oiDown && pxUp) {
        tags.push(
          tag(now, "oi_down_price_up", "OI ↓ + Price ↑", "neutral", `OI ${pct(dOi)} · price ${pct(dPx)} (15m)`, "OI Δ15m ≤ -0.20% and price Δ15m ≥ +0.15%", inputs),
        );
      } else if (oiDown && pxDown) {
        tags.push(
          tag(now, "oi_down_price_down", "OI ↓ + Price ↓", "down", `OI ${pct(dOi)} · price ${pct(dPx)} (15m)`, "OI Δ15m ≤ -0.20% and price Δ15m ≤ -0.15%", inputs),
        );
      } else if (oiUp) {
        tags.push(
          tag(now, "oi_up_price_flat", "OI ↑ · price flat", "neutral", `OI ${pct(dOi)} · price ${pct(dPx)} (15m)`, "OI Δ15m ≥ +0.20% with |price Δ15m| < 0.15%", inputs),
        );
      } else if (oiDown) {
        tags.push(
          tag(now, "oi_down_price_flat", "OI ↓ · price flat", "neutral", `OI ${pct(dOi)} · price ${pct(dPx)} (15m)`, "OI Δ15m ≤ -0.20% with |price Δ15m| < 0.15%", inputs),
        );
      }
    }
  }

  // 2. Funding regime
  if (input.fundingFresh && funding) {
    const inputs = { fundingRatePct: Math.round(funding.ratePct * 10_000) / 10_000, source: funding.source };
    if (funding.ratePct >= T.fundingHighPct) {
      tags.push(
        tag(now, "funding_elevated", "Funding elevated +", "caution", `${funding.ratePct.toFixed(4)}% · ${funding.source}`, "Funding rate ≥ +0.03%", inputs),
      );
    } else if (funding.ratePct <= T.fundingNegativePct) {
      tags.push(
        tag(now, "funding_negative", "Funding negative", "caution", `${funding.ratePct.toFixed(4)}% · ${funding.source}`, "Funding rate ≤ -0.01%", inputs),
      );
    }
  }

  // 3. Coinbase-vs-perp basis
  if (input.basisFresh && basis && basis.pct !== null && basis.abs !== null) {
    const inputs = { basisPct: n2(basis.pct), basisUsd: n2(basis.abs), spot: basis.spot, perp: basis.perpMark };
    if (basis.pct >= T.basisPct) {
      tags.push(
        tag(now, "perp_premium", "Perp premium +", "up", `Perp ${pct(basis.pct)} over Coinbase spot ($${basis.abs.toFixed(1)})`, "Perp mark ≥ +0.10% above Coinbase BTC-USD", inputs),
      );
    } else if (basis.pct <= -T.basisPct) {
      tags.push(
        tag(now, "perp_discount", "Perp discount", "down", `Perp ${pct(basis.pct)} vs Coinbase spot ($${basis.abs.toFixed(1)})`, "Perp mark ≤ -0.10% below Coinbase BTC-USD", inputs),
      );
    }
  }

  // 4. Aggressive taker flow skew (15m)
  if (input.flowFresh && flow) {
    const w = flow.windows["15m"];
    if (w.ready && w.deltaPct !== null) {
      const inputs = { deltaPct15m: n2(w.deltaPct), buyBtc: Math.round(w.buyBtc * 100) / 100, sellBtc: Math.round(w.sellBtc * 100) / 100, source: flow.source };
      if (w.deltaPct >= T.flowSkewPct15m) {
        tags.push(
          tag(now, "flow_buy_skew", "Taker buy skew (15m)", "up", `Δ ${pct(w.deltaPct)} · buy ${w.buyBtc.toFixed(2)} / sell ${w.sellBtc.toFixed(2)} BTC`, "Taker delta ≥ +15% of volume over 15m", inputs),
        );
      } else if (w.deltaPct <= -T.flowSkewPct15m) {
        tags.push(
          tag(now, "flow_sell_skew", "Taker sell skew (15m)", "down", `Δ ${pct(w.deltaPct)} · buy ${w.buyBtc.toFixed(2)} / sell ${w.sellBtc.toFixed(2)} BTC`, "Taker delta ≤ -15% of volume over 15m", inputs),
        );
      }
    }
  }

  // 5. Observed liquidation spike (5m)
  if (input.liquidationsFresh && liquidations && liquidations.ts !== null) {
    const total5m = liquidations.longUsd5m + liquidations.shortUsd5m;
    if (total5m >= T.liquidationSpikeUsd5m) {
      tags.push(
        tag(now, "liq_spike", "Liquidation spike (observed)", "caution", `${usd(total5m)} in 5m · longs ${usd(liquidations.longUsd5m)} / shorts ${usd(liquidations.shortUsd5m)}`, "Observed sampled liquidations ≥ $5M over 5m (partial coverage)", {
          longUsd5m: Math.round(liquidations.longUsd5m),
          shortUsd5m: Math.round(liquidations.shortUsd5m),
          sources: liquidations.sources.join(" + "),
        }),
      );
    }
  }

  // 6. Spread / basis divergence vs manual MT5 spread setting
  if (input.basisFresh && basis && basis.abs !== null && input.mt5Spread > 0 && Math.abs(basis.abs) > input.mt5Spread) {
    tags.push(
      tag(now, "basis_gt_spread", "Basis > MT5 spread", "caution", `|basis| $${Math.abs(basis.abs).toFixed(1)} > configured MT5 spread $${input.mt5Spread.toFixed(2)}`, "|perp mark − Coinbase spot| exceeds configured manual MT5 spread", {
        basisUsd: n2(basis.abs),
        mt5Spread: n2(input.mt5Spread),
      }),
    );
  }

  return tags;
}
