import { expect, it } from "vitest";
import { ResearchLog } from "../src/state/research";
import { CockpitDb } from "../src/state/db";

const boundary = 300000 * 60;
const rows = Array.from({ length: 60 }, (_, i) => ({
  time: i * 300,
  open: 100,
  high: i === 59 ? 103 : 101,
  low: 99,
  close: i === 59 ? 102 : 100,
  volume: 1,
}));
it.each(["restart", "gap", "target", "late", "unfinished"])("tracks only live confirmed setups (%s)", (mode) => {
  const db = new CockpitDb(":memory:");
  let log = new ResearchLog(db);
  try {
    log.start(boundary - 10000);
    if (mode !== "late") log.tick(boundary - 1000, 100, () => []);
    log.bars("M5", rows, mode === "unfinished" ? boundary - 1 : boundary + 5000);
    const pressure = { spot: 1, perp: -1, move: 2, source: "test" };
    log.tick(
      boundary + 6000,
      103,
      () => [],
      () => pressure,
    );
    const journal = () => log.report(boundary + 30000).forward;
    if (mode === "late" || mode === "unfinished") {
      expect(journal()).toHaveLength(0);
      return;
    }
    expect(journal()[0]).toMatchObject({ entry: 103, outcome: "Open", pressure });
    if (mode === "restart") {
      log.stop();
      log = new ResearchLog(db);
      log.start(boundary + 7000);
    }
    log.tick(boundary + (mode === "gap" ? 25000 : 8000), 109, () => []);
    expect(journal()).toHaveLength(1);
    expect(journal()[0]?.outcome).toBe(mode === "target" ? "Target" : "Gap");
  } finally {
    log.stop();
    db.close();
  }
});
