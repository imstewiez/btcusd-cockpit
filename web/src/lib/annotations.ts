import type { Candle, DepthSample, SpotDepth } from "../../../shared/types";
import { atPrice } from "../../../shared/liquidity";
import { study, type Plan } from "../../../shared/research";
import { fmtNum, fmtPrice } from "./format";
import type { Pressure } from "../../../shared/pressure";

const colors = {
  Breakout: "#51dcff",
  Failure: "#ff859d",
  Sweep: "#c79cff",
  Retest: "#69efbf",
  Exhaustion: "#ffbe69",
};
export function analyze(rows: Candle[], boundary: number, step: number) {
  const closed = rows.filter((b) => b.time < boundary / 1000);
  const flags: { time: number; price: number; above: boolean; kind: keyof typeof colors; level: number }[] = [];
  for (let i = Math.max(59, closed.length - 150); i < closed.length; i++) {
    const s = study(closed, i, step),
      b = closed[i]!;
    if (!s || (!s.event && !s.exhaustion)) continue;
    const above = s.event ? s.event.dir < 0 : s.exhaustion === "upper";
    flags.push({
      time: b.time,
      price: above ? b.high : b.low,
      above,
      kind: s.event?.kind ?? "Exhaustion",
      level: s.event?.level ?? b.close,
    });
  }
  const last = closed.at(-1)?.time === boundary / 1000 - step ? study(closed, closed.length - 1, step) : null;
  const volume = closed.slice(-6);
  const faded =
    last &&
    volume.slice(3).reduce((a, b) => a + b.volume, 0) < volume.slice(0, 3).reduce((a, b) => a + b.volume, 0);
  return { last, flags, faded };
}
export function nearby(
  book: SpotDepth | null,
  books: SpotDepth[],
  history: DepthSample[] | undefined,
  now: number,
  bid: boolean,
) {
  if (!book) return null;
  const p = book.profile,
    sign = bid ? 1 : -1;
  let price = 0,
    qty = 0;
  for (const [i, q] of (bid ? p.bids : p.asks).entries()) {
    const level = (bid ? p.bid : p.ask) - sign * i * p.step;
    const distance = sign * (book.mid - level);
    if (distance >= 0 && distance <= 100 && q > qty) {
      qty = q;
      price = level;
    }
  }
  if (!qty) return null;
  const old = history?.findLastIndex((s) => now - s.ts >= 60000) ?? -1;
  const chain = old < 0 ? [] : history!.slice(old);
  const venues = books
    .map((b) => b.source)
    .sort()
    .join(",");
  const ok =
    chain.length &&
    now - chain[0]!.ts < 75000 &&
    now - chain.at(-1)!.ts < 20000 &&
    chain.every(
      (s, i) => s.venues?.split(",").sort().join(",") === venues && (!i || s.ts - chain[i - 1]!.ts < 15500),
    );
  const prev = ok
    ? chain[0]!.levels.filter(
        ([v, q]) => q * sign > 0 && (book.mid - v) * sign >= 0 && Math.abs(book.mid - v) <= 100,
      )
    : [];
  const was = prev.find((l) => l[0] === price);
  const change = was
    ? fmtNum((qty / Math.abs(was[1]) - 1) * 100, 0) + "% vs ~1m"
    : ok
      ? "outside prior top groups"
      : "no comparable sample";
  const prior = prev[0];
  let loss = "";
  if (prior && prior[0] !== price) {
    const ratio = atPrice(p, prior[0], bid) / Math.abs(prior[1]);
    if (ratio < 0.75)
      loss =
        "Prior group at " +
        fmtNum(prior[0], 0) +
        (ratio ? " shrank " + fmtNum(100 * (1 - ratio), 0) + "%" : " left visible depth");
  }
  return { price, qty, change, loss };
}
export type Overlay = { flags: ReturnType<typeof analyze>["flags"]; plan: Plan | null; profile: Pressure | null };
type Scene = {
  width: number;
  height: number;
  offset: number;
  x: (t: number) => number | null;
  y: (v: number) => number | null;
  cursor: { x: number; y: number } | null;
  overlay: Overlay;
};
export function annotate(
  c: CanvasRenderingContext2D,
  s: Scene,
  badge: (c: CanvasRenderingContext2D, x: number, y: number, t: string, col: string) => void,
) {
  const {
    width: w,
    height: h,
    offset,
    overlay: { flags, plan },
  } = s;
  c.save();
  const data = s.overlay.profile;
  if (data && data.profile.length) {
    const peak = Math.max(...data.profile.map((v) => v.buy + v.sell));
    const scale = Math.min(136, w * 0.17) / peak;
    const counts = new Map<number, number>();
    for (const step of data.steps)
      if (step) {
        const bin = Math.floor(step.close / 5) * 5;
        counts.set(bin, (counts.get(bin) ?? 0) + 1);
      }
    const most = Math.max(...counts.values());
    for (const row of data.profile) {
      const y = s.y(row.price),
        next = s.y(row.price + 5);
      if (y == null || next == null || y < 0 || next > h || y - next < 0.5) continue;
      const bh = Math.max(1, (y - next) * 0.82);
      c.fillStyle = "#3de3cf99";
      c.fillRect(0, next, scale * row.buy, bh);
      c.fillStyle = "#ff467b99";
      c.fillRect(scale * row.buy, next, scale * row.sell, bh);
      if (counts.get(row.price) === most && most > 1) {
        c.fillStyle = "#ffc2491c";
        c.fillRect(0, next, w, bh);
        c.fillStyle = "#ffc249bd";
        c.fillRect(0, next, w, 1);
      }
    }
  }
  let label: { x: number; y: number; text: string; color: string } | null = null;
  let last = -100;
  for (const f of flags) {
    const x = s.x(f.time),
      base = s.y(f.price);
    if (x == null || base == null || x < 9 || x > w - 10 || x - last < 20) continue;
    const y = base + (f.above ? -16 : 16);
    if (y < 9 || y > h - 9) continue;
    last = x;
    const col = colors[f.kind];
    c.beginPath();
    c.arc(x, y, 7.5, 0, Math.PI * 2);
    c.fillStyle = "#091428";
    c.fill();
    c.strokeStyle = col;
    c.stroke();
    c.font = "bold 9px Inter";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillStyle = col;
    c.fillText(f.kind[0]!, x, y + 0.5);
    if (s.cursor && Math.hypot(s.cursor.x - x, s.cursor.y - y) < 12)
      label = {
        x: Math.max(3, Math.min(w - 168, x - 60)),
        y: y > 40 ? y - 24 : y + 24,
        text: f.kind + "  " + fmtPrice(f.level + offset),
        color: col,
      };
  }
  c.textAlign = "left";
  if (plan) {
    const base = s.y(plan.price - offset);
    if (base != null) {
      const start = Math.max(0, w * 0.66);
      let prev = -22;
      const lines: [number, string, string][] = [
        [plan.price, "ENTRY", "#6edaff"],
        [plan.stop, "INVALID", "#ff6488"],
        [plan.target, "TARGET", "#29e5ba"],
      ];
      for (const [v, name, col] of lines.sort((a, b) => b[0] - a[0])) {
        const py = s.y(v - offset);
        if (py == null) continue;
        c.fillStyle = col + "24";
        c.fillRect(start, base, w - start, py - base);
        c.fillStyle = col;
        c.fillRect(0, Math.round(py), w, 1);
        const ly = Math.max(13, prev + 24, Math.min(py, h - 13));
        if (ly !== py) {
          c.strokeStyle = col;
          c.beginPath();
          c.moveTo(6, py);
          c.lineTo(14, ly);
          c.stroke();
        }
        badge(c, 14, ly, name + "   " + fmtPrice(v), col);
        prev = ly;
      }
    }
  }
  if (label) badge(c, label.x, label.y, label.text, label.color);
  c.restore();
}
