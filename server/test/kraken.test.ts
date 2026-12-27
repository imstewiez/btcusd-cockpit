import { describe, expect, it } from "vitest";
import { parseQuote, KrakenTicker } from "../src/feeds/kraken";
import { Hub } from "../src/hub";

const now = Date.now();
function frame(fields: Record<string,unknown> = {}) {
  return JSON.stringify({channel:"ticker", type:"update", data:[{
    symbol:"BTC/USD", timestamp:new Date(now).toISOString(), bid:100, ask:102, change_pct:1, ...fields,
  }]});
}

describe("Kraken backup", () => {
  it("only accepts recent USD quotes with a valid spread and numeric fields", () => {
    expect(parseQuote(frame(),now)?.bid).toBe(100);
    for(const bad of [{symbol:"BTC/USDT"},{ask:99},{bid:"10"},{timestamp:"invalid"},{change_pct:null}])
      expect(parseQuote(frame(bad),now)).toBeNull();
    expect(parseQuote(frame(),now+10_001)).toBeNull();
    expect(parseQuote(frame(),now-2_001)).toBeNull();
    expect(parseQuote('{"channel":"heartbeat"}',now)).toBeNull();
  });
  it("keeps backup quotes out of Coinbase analytics and rejects reversed, stale or disconnected data", () => {
    const hub=new Hub({dbPath:":memory:"});
    try {
      const feed=(hub as unknown as { kraken:KrakenTicker }).kraken;
      feed.ingest(frame({symbol:"ETH/USD"}),now);
      expect(hub.buildSnapshot(now).reference).toBeNull();
      feed.ingest(frame(),now);
      feed.ingest(frame({bid:96,timestamp:new Date(now-1).toISOString()}),now);
      const snap=hub.buildSnapshot(now);
      expect(snap.reference).toMatchObject({kind:"kraken_fallback",price:101});
      expect(snap.basis.spot).toBeNull();
      expect(snap.candles.M5).toEqual([]);
      expect(hub.buildSnapshot(now+10_001).reference).toBeNull();
      hub.health.setReconnecting(["kraken"],"lost");
      expect(hub.buildSnapshot(now).reference).toBeNull();
    } finally { hub.stop(); }
  });
});
