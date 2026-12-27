import type { Candle, DepthSample, Mt5SidecarInfo, TradeTape } from "./types";
export type Pattern = "Breakout" | "Sweep" | "Failure" | "Retest";
export type Direction = 1 | -1;
export interface Event {
  kind: Pattern;
  dir: Direction;
  level: number;
  time: number;
  unit: number;
  volume: number;
  aligned: boolean;
}
export interface Observation {
  pressure?: { spot: number | null; perp: number | null; move: number | null; source: string | null };
  event: Event;
  entry: number;
  opened: number;
  exit?: number;
  ended?: number;
  outcome: "Open" | "Target" | "Stop" | "Timeout" | "Gap";
}
export interface Costs {
  spread: number;
  slip: number;
  fee: number;
}
export const example: Costs = { spread: 15, slip: 2, fee: 1 };
function fresh(ts: number | null, now: number) {
  return ts != null && now - ts >= -2000 && now - ts < 15000;
}
export function tickSpread(mt: Mt5SidecarInfo, now: number) {
  const t = mt.tick;
  return mt.available && t && fresh(t.ts, now) && fresh(mt.ts, now) && t.bid > 0 && t.ask >= t.bid && Number.isFinite(t.ask)
    ? t.ask - t.bid
    : null;
}
export function brokerStatus(mt: Mt5SidecarInfo, now: number) {
  if (!mt.available || !fresh(mt.ts, now)) return "bridge_offline";
  if (tickSpread(mt, now) !== null) return "live";
  if (mt.tick && !(now - mt.tick.ts >= 15000)) return "invalid";
  return (mt.maintenanceUntil ?? 0) > now ? "maintenance" : "paused";
}
export function friction(entry: number, exit: number, c: Costs) {
  return c.spread + 2 * c.slip + ((entry + exit) * c.fee) / 10000;
}
export function scenario(price: number, unit: number, dir: Direction, c: Costs) {
  const stop = price - dir * unit,
    target = price + dir * 1.5 * unit;
  const cost = friction(price, target, c);
  const risk = unit + friction(price, stop, c);
  return {
    price,
    unit,
    dir,
    stop,
    target,
    cost,
    risk,
    reward: unit * 1.5 - cost,
    ratio: (unit * 1.5 - cost) / risk,
  };
}
export type Plan = ReturnType<typeof scenario>;

function extrema(rows: Candle[]) {
  return { high: Math.max(...rows.map((b) => b.high)), low: Math.min(...rows.map((b) => b.low)) };
}
function ema(rows: Candle[], period: number) {
  let x = 0;
  rows.forEach((b, i) => {
    x += (b.close - x) * (i < period ? 1 / (i + 1) : 2 / (period + 1));
  });
  return x;
}
export function valid(b: Candle) {
  return (
    Number.isFinite(b.high + b.low + b.open + b.close + b.volume) &&
    b.volume >= 0 &&
    b.low > 0 &&
    b.high >= Math.max(b.close, b.open) &&
    b.low <= Math.min(b.close, b.open)
  );
}

/** Closed bar at i and exactly 59 preceding bars. Future bars are never inspected. */
export function study(rows: Candle[], i: number, seconds: number) {
  if (i < 59 || i >= rows.length) return null;
  const r = rows.slice(i - 59, i + 1),
    b = r[59]!;
  if (r.some((bar, j) => !valid(bar) || bar.time !== b.time - (59 - j) * seconds || bar.time % seconds !== 0))
    return null;
  const prior = r.slice(39, 59);
  const { high, low } = extrema(prior);
  const avg = prior.reduce((a, x) => a + x.volume, 0) / 20;
  const unit =
    r
      .slice(-14)
      .reduce((a, c, j) => a + Math.max(c.high, r[45 + j]!.close) - Math.min(c.low, r[45 + j]!.close), 0) / 14;
  if (!(unit > 0 && avg > 0 && high > low)) return null;
  const volume = b.volume / avg,
    fast = ema(r, 20),
    slow = ema(r, 50);
  const slope = b.close - r[56]!.close,
    previous = r[56]!.close - r[53]!.close;
  const move = slope / unit;
  const momentum =
    slope * previous < 0
      ? "reversed"
      : Math.abs(slope) > 1.25 * Math.abs(previous)
        ? "accelerating"
        : Math.abs(slope) < 0.75 * Math.abs(previous)
          ? "slowing"
          : "steady";
  const upper = b.high - Math.max(b.open, b.close),
    lower = Math.min(b.open, b.close) - b.low;
  const exhaustion =
    volume >= 1.5 && b.high - b.low >= unit
      ? upper >= (b.high - b.low) * 0.5 && r[58]!.close > r[55]!.close
        ? "upper"
        : lower >= (b.high - b.low) * 0.5 && r[58]!.close < r[55]!.close
          ? "lower"
          : null
      : null;
  const match = (kind: Pattern, dir: Direction, level: number): Event => ({
    kind,
    dir,
    level,
    time: b.time,
    unit,
    volume,
    aligned: dir * (fast - slow) > 0 && dir * (b.close - fast) > 0,
  });
  let event: Event | null = null;
  // Follow the most recent unbroken range escape for up to three subsequent bars.
  for (let j = 58; j >= 56; j--) {
    const old = extrema(r.slice(j - 20, j)),
      close = r[j]!.close;
    const d = close > old.high ? 1 : close < old.low ? -1 : 0;
    if (!d) continue;
    const level = d === 1 ? old.high : old.low;
    if (r.slice(j + 1, 59).some((x) => (x.close - level) * d <= 0)) break;
    if ((b.close - level) * d <= 0) event = match("Failure", d === 1 ? -1 : 1, level);
    else if (d === 1 ? b.low <= level + 0.15 * unit : b.high >= level - 0.15 * unit)
      event = match("Retest", d, level);
    break;
  }
  if (!event) {
    if (b.close > high) event = match("Breakout", 1, high);
    else if (b.close < low) event = match("Breakout", -1, low);
    else if (b.high > high && b.low >= low) event = match("Sweep", -1, high);
    else if (b.low < low && b.high <= high) event = match("Sweep", 1, low);
  }
  return { event, high, low, unit, momentum, move, volume, exhaustion, time: b.time, close: b.close };
}
export type Study = NonNullable<ReturnType<typeof study>>;
export function absorption(tape: TradeTape | null, unit: number) {
  if (!tape || tape.partial || tape.seconds < 60 || tape.move == null || unit <= 0) return null;
  const total = tape.buys + tape.sells;
  if (total <= 0) return null;
  const share = tape.buys / total;
  if (share >= 0.7 && tape.move <= 0.1 * unit)
    return "Buyers took ≥70% of volume but made little or no progress. Possible sell-side absorption.";
  if (share <= 0.3 && tape.move >= -0.1 * unit)
    return "Sellers took ≥70% of volume but made little or no progress. Possible buy-side absorption.";
  return null;
}

export function simulate(rows: Candle[], i: number, event: Event): Observation | null {
  const open = rows[i + 1];
  if (!open || open.time !== event.time + 300 || !valid(open)) return null;
  const entry = open.open,
    dir = event.dir,
    unit = event.unit;
  const result: Observation = { event, entry, opened: open.time * 1000, outcome: "Open" };
  for (let j = 1; j <= 12; j++) {
    const b = rows[i + j];
    if (!b) return null;
    if (b.time !== event.time + 300 * j || !valid(b)) return null;
    const bad = dir === 1 ? b.low : b.high,
      good = dir === 1 ? b.high : b.low;
    const stopped = dir * (bad - entry) <= -unit;
    const hit = dir * (good - entry) >= unit * 1.5;
    if (stopped || hit || j === 12) {
      // A gap through the stop receives the worse opening price. On ambiguous bars the stop wins.
      const exit = stopped
        ? entry + dir * Math.min(-unit, dir * (b.open - entry))
        : hit
          ? entry + dir * 1.5 * unit
          : b.close;
      return {
        ...result,
        exit,
        ended: (b.time + 300) * 1000,
        outcome: stopped ? "Stop" : hit ? "Target" : "Timeout",
      };
    }
  }
  return null;
}
export function replay(rows: Candle[], filter: (e: Event) => boolean = () => true) {
  const observations: Observation[] = [];
  let next = 0,
    breaks = 0,
    failures = 0,
    skipped = 0;
  for (let i = 59; i < rows.length; i++) {
    const e = study(rows, i, 300)?.event;
    if (!e || !filter(e)) continue;
    if (e.kind === "Breakout") {
      const follow = rows.slice(i + 1, i + 4);
      if (follow.length === 3 && follow.every((b, j) => b.time === e.time + 300 * (j + 1) && valid(b))) {
        breaks++;
        if (follow.some((b) => e.dir * (b.close - e.level) <= 0)) failures++;
      }
    }
    if ((e.time + 300) * 1000 < next) continue;
    const o = simulate(rows, i, e);
    if (!o) {
      skipped++;
      continue;
    }
    observations.push(o);
    next = o.ended!;
  }
  return { observations, breaks, failures, skipped };
}
export function metrics(data: Observation[], costs: Costs) {
  let equity = 0,
    peak = 0,
    drawdown = 0,
    wins = 0,
    losses = 0,
    gross = 0,
    won = 0,
    lost = 0;
  const points = [0],
    results: { o: Observation; r: number }[] = [];
  for (const o of data) {
    if (o.exit == null || o.outcome === "Gap" || o.outcome === "Open") continue;
    const pnl = o.event.dir * (o.exit - o.entry);
    const plan = scenario(o.entry, o.event.unit, o.event.dir, costs);
    const r = (pnl - friction(o.entry, o.exit, costs)) / plan.risk;
    gross += pnl / plan.risk;
    if (r > 0) {
      wins++;
      won += r;
    } else if (r < 0) {
      losses++;
      lost -= r;
    }
    equity += r;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
    points.push(equity);
    results.push({ o, r });
  }
  const n = results.length;
  return {
    points,
    results,
    n,
    wins,
    losses,
    winRate: n ? wins / n : null,
    average: n ? equity / n : null,
    payoff: wins && losses ? won / wins / (lost / losses) : null,
    gross,
    equity,
    drawdown,
  };
}

export function wallTests(samples: DepthSample[], bars: Candle[]) {
  const byTime = new Map(bars.filter(valid).map((b) => [b.time, b]));
  const busy = new Map<number, number>();
  const out: { ts: number; bid: boolean; level: number; qty: number; held: boolean }[] = [];
  for (const sample of samples) {
    const from = Math.floor(sample.ts / 60000) * 60 + 60;
    const future = Array.from({ length: 5 }, (_, i) => byTime.get(from + 60 * i));
    if (future.some((b) => !b)) continue;
    const start = future[0]!.open,
      end = future[4]!.close;
    for (const dir of [1, -1]) {
      const strongest = sample.levels
        .filter(([p, q]) => q * dir > 0 && (start - p) * dir > 0 && (start - p) * dir <= 100)
        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
      if (!strongest) continue;
      const [price, q] = strongest;
      if ((busy.get(price * dir) ?? 0) > from) continue;
      busy.set(price * dir, from + 300);
      if (future.some((b) => (dir === 1 ? b!.low <= price : b!.high >= price)))
        out.push({ ts: sample.ts, bid: dir === 1, level: price, qty: Math.abs(q), held: (end - price) * dir > 0 });
    }
  }
  return out;
}
export interface ResearchData {
  now: number;
  bars: Candle[];
  forward: Observation[];
  walls: ReturnType<typeof wallTests>;
  wallCount: number;
  wallStart: number | null;
  started: number | null;
  lastWatch: number | null;
}

const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  hour: "2-digit",
  weekday: "short",
});
export function newYorkTest(rows: Candle[]) {
  const out: { ts: number; prior: number; first: number; after: number }[] = [];
  for (let i = 6; i + 5 < rows.length; i++) {
    const b = rows[i]!;
    if (b.time % 3600 !== 0) continue;
    const time = eastern.formatToParts(b.time * 1000);
    if (
      time.find((p) => p.type === "hour")?.value !== "10" ||
      time.some((p) => p.type === "weekday" && /^S/.test(p.value))
    )
      continue;
    if (rows.slice(i - 6, i + 6).some((c, j) => !valid(c) || c.time !== b.time + (j - 6) * 300)) continue;
    out.push({
      ts: b.time * 1000,
      prior: rows[i - 1]!.close - rows[i - 6]!.open,
      first: b.close - b.open,
      after: rows[i + 5]!.close - b.close,
    });
  }
  return out;
}
