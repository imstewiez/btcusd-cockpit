import { config } from "../config";
import { createLogger } from "../logger";
import type { CockpitDb } from "../state/db";
import type { Candle } from "../../../shared/types";
import { fetchCoinbaseCandles } from "./coinbase";
import { parseCoinbaseRestCandles } from "../normalize/parsers";

export const MONTH = 30 * 86400_000;
const logger = createLogger("replay");

/** Public Coinbase 5m history, fetched once per missing page, never used to open forward observations. */
export async function fillReplay(db: CockpitDb, stopped: () => boolean) {
  const end = Math.floor((Date.now() - 10000) / 300000) * 300;
  const start = end - MONTH / 1000;
  const known = new Set(db.journal<Candle>("M5", start * 1000).map((b) => b.time));
  for (let until = end; until > start && !stopped(); until -= 300 * 300) {
    const from = Math.max(start, until - 300 * 300);
    let missing = false;
    for (let i = from; i < until; i += 300)
      if (!known.has(i)) {
        missing = true;
        break;
      }
    if (!missing) continue;
    const raw = await fetchCoinbaseCandles({
      baseUrl: config.coinbaseRestUrl,
      granularitySec: 300,
      bars: (until - from) / 300,
      nowMs: until * 1000 - 1,
      logger,
    });
    if (stopped() || !raw) return;
    const rows = parseCoinbaseRestCandles(raw).filter(
      (b) => b.time % 300 === 0 && b.time >= from && b.time < until,
    );
    db.record(
      "M5",
      rows.map((value) => ({ ts: value.time * 1000, value })),
    );
    await new Promise((resolve) => setTimeout(resolve, 1150));
  }
}
