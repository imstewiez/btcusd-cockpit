import type { Candle, DepthSample, Timeframe } from "../../../shared/types";
import { study, valid, wallTests, type Observation, type ResearchData } from "../../../shared/research";
import { MONTH, fillReplay } from "../feeds/replay";
import { createLogger } from "../logger";
import type { CockpitDb } from "./db";

const day = 86400000;
export class ResearchLog {
  private timer?: ReturnType<typeof setTimeout>;
  private active = false;
  private since = 0;
  private confirmed = 0;
  private handled = 0;
  private minute = 0;
  private last: number | null = null;
  private open?: Observation;
  constructor(private db: CockpitDb) {}

  start(now = Date.now()) {
    this.active = true;
    this.since = now;
    if (!this.db.journal("watch", 0).length) this.db.record("watch", [{ ts: 1, value: now }]);
    for (const o of this.db.journal<Observation>("forward", 0)) {
      if (o.outcome === "Open") this.save({ ...o, outcome: "Gap", ended: now });
    }
    this.timer = setTimeout(() => {
      void fillReplay(this.db, () => !this.active).catch(() =>
        createLogger("research").warn("Historical replay refresh failed"),
      );
    }, 15000);
  }
  stop() {
    this.active = false;
    clearTimeout(this.timer);
  }
  bars(tf: Timeframe, bars: Candle[], requestedAt: number) {
    if (tf !== "M1" && tf !== "M5") return;
    const step = tf === "M1" ? 60 : 300;
    const closed = bars.filter((b) => valid(b) && b.time % step === 0 && (b.time + step) * 1000 <= requestedAt);
    this.db.record(
      tf,
      closed.map((value) => ({ ts: value.time * 1000, value })),
    );
    if (tf === "M5") for (const b of closed) this.confirmed = Math.max(this.confirmed, (b.time + step) * 1000);
  }
  private save(o: Observation) {
    this.db.record("forward", [{ ts: o.opened, value: o }]);
    this.open = o.outcome === "Open" ? o : undefined;
  }
  tick(now: number, mid: number | null, history: () => DepthSample[], capture?: () => Observation["pressure"]) {
    if (!this.active) return;
    const minute = Math.floor(now / 60000) * 60000;
    if (minute !== this.minute) {
      if (Math.floor(this.minute / day) !== Math.floor(now / day)) this.db.expireLab(now - MONTH - day);
      const value = history()
        .filter((s) => s.ts >= minute - 60000 && s.ts < minute)
        .at(-1);
      if (value) this.db.record("walls", [{ ts: minute - 60000, value }]);
      this.minute = minute;
    }
    if (this.last === null || now - this.last > 15000 || now < this.last) {
      if (this.open) this.save({ ...this.open, ended: now, outcome: "Gap" });
      this.since = now;
    }
    if (mid == null || !Number.isFinite(mid) || mid <= 0) return;
    this.last = now;
    const boundary = Math.floor(now / 300000) * 300000;
    if (this.open) {
      if (this.open.opened < boundary) this.handled = boundary;
      const { event, entry, opened } = this.open;
      const delta = (mid - entry) * event.dir;
      const outcome =
        delta <= -event.unit
          ? "Stop"
          : delta >= 1.5 * event.unit
            ? "Target"
            : now - opened >= 3600000
              ? "Timeout"
              : null;
      if (outcome) this.save({ ...this.open, exit: mid, ended: now, outcome });
      return;
    }
    // Only a live history refresh can confirm a boundary. Replay downloads cannot open observations.
    if (
      this.since >= boundary ||
      this.handled >= boundary ||
      now - boundary >= 60000 ||
      this.confirmed !== boundary
    )
      return;
    const rows = this.db.journal<Candle>("M5", boundary - 60 * 300000).filter((b) => b.time * 1000 < boundary);
    const event = study(rows, rows.length - 1, 300)?.event;
    if (event) this.save({ event, entry: mid, opened: now, outcome: "Open", pressure: capture?.() });
    this.handled = boundary;
  }
  report(now: number): ResearchData {
    const since = now - 7 * day;
    const samples = this.db.journal<DepthSample>("walls", since);
    return {
      now,
      bars: this.db.journal<Candle>("M5", now - MONTH).filter((b) => (b.time + 300) * 1000 <= now),
      forward: this.db.journal<Observation>("forward", now - MONTH),
      walls: wallTests(samples, this.db.journal<Candle>("M1", since)),
      wallCount: samples.length,
      wallStart: samples[0]?.ts ?? null,
      started: this.db.journal<number>("watch", 0)[0] ?? null,
      lastWatch: this.last,
    };
  }
}
