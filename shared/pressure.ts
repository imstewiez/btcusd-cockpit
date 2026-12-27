import type { Candle, Fill } from "./types";

export interface Slice {
  ts: number;
  open: number;
  close: number;
  high: number;
  low: number;
  spot: number;
  perp: number | null;
  buy: number;
  sell: number;
  large: number;
}
export interface Pressure {
  now: number;
  source: string | null;
  steps: (Slice | null)[];
  profile: { price: number; buy: number; sell: number }[];
}

// Wait for both edges to be bracketed by observed fills and for contiguous trade IDs.
// Missing prints split the picture, even when the exchange connection looks healthy.
export function summarizeFills(fills: Fill[], now: number, delta: (from: number, to: number) => number | null) {
  const end = Math.floor((now - 1000) / 5000) * 5000;
  fills.sort((a, b) => a.id - b.id);
  const steps: (Slice | null)[] = [];
  const profile = new Map<number, { price: number; buy: number; sell: number }>();
  let i = 0;
  for (let ts = end - 900000; ts < end; ts += 5000) {
    while (i < fills.length && fills[i]!.ts < ts) i++;
    const start = i;
    let ok = i > 0;
    while (i < fills.length && fills[i]!.ts < ts + 5000) {
      if (fills[i - 1]?.id !== fills[i]!.id - 1) ok = false;
      i++;
    }
    if (!ok || i === start || !fills[i] || fills[i]!.id !== fills[i - 1]!.id + 1) {
      steps.push(null);
      continue;
    }
    const open = fills[start]!.price;
    const s: Slice = {
      ts,
      open,
      close: fills[i - 1]!.price,
      high: open,
      low: open,
      spot: 0,
      perp: delta(ts, ts + 5000),
      buy: 0,
      sell: 0,
      large: 0,
    };
    for (let j = start; j < i; j++) {
      const f = fills[j]!,
        price = Math.floor(f.price / 5) * 5;
      const p = profile.get(price) ?? { price, buy: 0, sell: 0 };
      const side = f.buy ? "buy" : "sell";
      p[side] += f.qty;
      s[side] += f.qty;
      profile.set(price, p);
      s.high = Math.max(s.high, f.price);
      s.low = Math.min(s.low, f.price);
      if (f.qty * f.price >= 100000) s.large++;
    }
    s.spot = s.buy - s.sell;
    steps.push(s);
  }
  return { steps, profile: [...profile.values()].sort((a, b) => b.price - a.price) };
}

export function mergeSteps(steps: (Slice | null)[], count: number) {
  const result: (Slice | null)[] = [];
  for (let i = steps.length - count; i >= 0; i -= count) {
    const group = steps.slice(i, i + count);
    if (group.some((s) => !s)) {
      result.unshift(null);
      continue;
    }
    const valid = group as Slice[];
    const sum = (k: "spot" | "perp" | "buy" | "sell" | "large") => valid.reduce((a, s) => a + (s[k] ?? 0), 0);
    result.unshift({
      ts: valid[0]!.ts,
      open: valid[0]!.open,
      close: valid.at(-1)!.close,
      high: Math.max(...valid.map((s) => s.high)),
      low: Math.min(...valid.map((s) => s.low)),
      buy: sum("buy"),
      sell: sum("sell"),
      spot: sum("spot"),
      large: sum("large"),
      perp: valid.some((s) => s.perp === null) ? null : sum("perp"),
    });
  }
  return result;
}

export function fourHours(rows: Candle[], now: number) {
  const end = Math.floor(now / 14400000) * 14400;
  const bars = rows.filter((b) => b.time >= end - 14400 && b.time < end);
  if (bars.length !== 4 || bars.some((b, i) => b.time !== end - (4 - i) * 3600)) return null;
  return {
    high: Math.max(...bars.map((b) => b.high)),
    low: Math.min(...bars.map((b) => b.low)),
    move: bars[3]!.close - bars[0]!.open,
  };
}
