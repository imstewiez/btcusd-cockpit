import { describe, expect, it } from "vitest";
import { maintenanceTracker } from "../src/maintenance";
import { brokerStatus, tickSpread } from "../../shared/research";
import type { Mt5SidecarInfo } from "../../shared/types";

const now = 100000;
const notice = { reportedAt: now, until: now + 60000 };
const tick = { ts: now - 15000, bid: 100, ask: 101, spread: 1 };
const mt: Mt5SidecarInfo = {
  available: true, ts: now, tick,
  account: { server: "PUPrime-Live", login: 0, balance: 0, equity: 0, currency: "USD", leverage: 1 }
};
describe("broker outage attribution", () => {
  it("requires a matching operator notice and never accepts frozen prices", () => {
    const track = maintenanceTracker(notice);
    expect(brokerStatus(mt, now)).toBe("paused");
    expect(brokerStatus(track({ ...mt, account: { ...mt.account!, server: "Other" } }, now), now)).toBe("paused");
    const frozen = track(mt, now);
    expect(brokerStatus(frozen, now)).toBe("maintenance");
    expect(tickSpread(frozen, now)).toBeNull();
    expect(brokerStatus({ ...frozen, ts: notice.until }, notice.until)).toBe("paused");
    expect(brokerStatus(track({ ...mt, ts: notice.until }, notice.until), notice.until)).toBe("paused");
  });
  it("keeps bridge failure and invalid quotes separate", () => {
    const track = maintenanceTracker(notice);
    for (const data of [{ ...mt, available: false }, { ...mt, ts: now - 15000 }])
      expect(brokerStatus(track(data, now), now)).toBe("bridge_offline");
    expect(brokerStatus(track({ ...mt, tick: { ...tick, ts: now, ask: 0 } }, now), now)).toBe("invalid");
  });
  it("clears early on recovery and avoids replay after a second pause", () => {
    const track = maintenanceTracker(notice);
    expect(brokerStatus(track(mt, now), now)).toBe("maintenance");
    const recovered = track({ ...mt, tick: { ...tick, ts: now + 1 } }, now + 1);
    expect(brokerStatus(recovered, now + 1)).toBe("live");
    expect(tickSpread(recovered, now + 1)).toBe(1);
    expect(brokerStatus(track({ ...mt, tick: null }, now + 2), now + 2)).toBe("paused");
    const later = now + 20000;
    expect(brokerStatus(maintenanceTracker(notice)({ ...recovered, ts: later }, later), later)).toBe("paused");
  });
});
