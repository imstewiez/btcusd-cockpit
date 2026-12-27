import { it, expect } from "vitest";
import { study, metrics, simulate, replay, wallTests, scenario, tickSpread, absorption } from "../research";
import { summarizeFills, mergeSteps, fourHours } from "../pressure";
import { newYorkTest } from "../research";
import type { Mt5SidecarInfo, TradeTape } from "../types";

const bar = (i: number, close = 100) => ({
  time: i * 300,
  open: 100,
  high: Math.max(close, 101),
  low: Math.min(close, 99),
  close,
  volume: 2,
});
const rows = Array.from({ length: 59 }, (_, i) => bar(i)).concat(bar(59, 102));
const e = study(rows, 59, 300)!.event!;
const zero = { spread: 0, fee: 0, slip: 0 };

it("tracks the New York weekday window on both sides of daylight saving and excludes gaps", () => {
  const rows = (iso: string) =>
    Array.from({ length: 12 }, (_, i) => ({
      ...bar(i, i === 6 ? 101 : 100),
      time: Date.parse(iso) / 1000 + (i - 6) * 300,
    }));
  for (const iso of ["2026-03-06T15:00Z", "2026-03-09T14:00Z"]) {
    expect(newYorkTest(rows(iso))[0]).toMatchObject({ prior: 0, first: 1, after: -1 });
    expect(newYorkTest(rows(iso).slice(1))).toEqual([]);
  }
  expect(newYorkTest(rows("2026-03-07T15:00Z"))).toEqual([]);
});

it("detects closed range events with no future data or broken candles", () => {
  expect(e).toMatchObject({ kind: "Breakout", level: 101, dir: 1 });
  expect(study([...rows, bar(60)], 59, 300)?.event).toEqual(e);
  expect(study([...rows, bar(60)], 60, 300)?.event).toMatchObject({ kind: "Failure", dir: -1 });
  expect(study([...rows, bar(60, 102)], 60, 300)?.event?.kind).toBe("Retest");
  expect(study([...rows.slice(0, -1), { ...bar(59), low: 98 }], 59, 300)?.event).toMatchObject({
    kind: "Sweep",
    dir: 1,
  });
  expect(study([...rows, bar(61)], 60, 300)).toBeNull();
  expect(study([...rows.slice(0, -1), { ...bar(59), low: 202 }], 59, 300)).toBeNull();
});
it("takes the stop on dual hits and accounts for gaps, costs and drawdown", () => {
  const event = { ...e, unit: 2 };
  const b = { ...bar(60), high: 104, low: 97 };
  const stop = simulate([...rows, b], 59, event)!;
  const target = simulate([...rows, { ...b, low: 99 }], 59, event)!;
  expect(stop.exit).toBe(98);
  expect(target.exit).toBe(103);
  expect(simulate([...rows, bar(60), { ...bar(61), open: 96, low: 95 }], 59, event)?.exit).toBe(96);
  expect(simulate([...rows, bar(60), bar(62)], 59, event)).toBeNull();
  expect(metrics([stop, target, stop, stop], zero)).toMatchObject({ drawdown: 2, equity: -1.5, payoff: 1.5 });
  expect(scenario(100, 2, 1, { spread: 1, slip: 0.5, fee: 1 }).cost).toBeCloseTo(2.0203);
  expect(metrics([stop, { ...target, outcome: "Gap" }], { ...zero, spread: 1 }).equity).toBe(-1);
  expect(replay([...rows, ...Array.from({ length: 15 }, (_, j) => bar(60 + j))])).toMatchObject({
    failures: 1,
    breaks: 1,
  });
});
it("requires five complete minutes after the wall and suppresses duplicate levels", () => {
  const sample = {
    ts: 59000,
    venues: "test",
    levels: [
      [99, 5],
      [101, -2],
    ] as [number, number][],
  };
  const bars = Array.from({ length: 6 }, (_, i) => ({ ...bar(i), time: (1 + i) * 60 }));
  expect(wallTests([sample], bars.slice(1))).toEqual([]);
  expect(wallTests([sample, { ...sample, ts: 119000 }], bars).map((t) => t.held)).toEqual([true, true]);
});
it("excludes stale ticks and incomplete absorption windows", () => {
  const mt = { available: true, ts: 20000, tick: { ts: 1000, bid: 100, ask: 101 } } as Mt5SidecarInfo;
  expect(tickSpread(mt, 20000)).toBeNull();
  expect(tickSpread({ ...mt, ts: 1000 }, 1500)).toBe(1);
  const tape = { partial: true, seconds: 60, buys: 8, sells: 1, move: -2 } as TradeTape;
  expect(absorption(tape, 2)).toBeNull();
  expect(absorption({ ...tape, partial: false }, 2)).toContain("sell-side");
});
it("rejects incomplete flow bins and keeps perpetual gaps distinct", () => {
  const fills = Array.from({ length: 33 }, (_, i) => ({
    ts: 900000 + (i - 1) * 1000,
    id: i,
    price: 50000,
    qty: 2,
    buy: i % 2 === 0,
  }));
  const calc = () => summarizeFills(fills, 931000, () => null);
  expect(mergeSteps(calc().steps, 6).at(-1)).toMatchObject({ spot: 0, perp: null, large: 30 });
  expect(calc().profile[0]).toMatchObject({ buy: 30, sell: 30 });
  fills.splice(5, 1);
  expect(mergeSteps(calc().steps, 6).at(-1)).toBeNull();
  expect(fourHours([bar(0)], 14400000)).toBeNull();
});
