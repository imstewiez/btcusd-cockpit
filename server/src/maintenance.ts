import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brokerStatus } from "../../shared/research";
import type { Mt5SidecarInfo } from "../../shared/types";

interface Notice { reportedAt: number; until: number }

export function readMaintenance(root: string): Notice | null {
  try {
    const { reportedAt, until } = JSON.parse(readFileSync(join(root, "data", "maintenance.json"), "utf8").replace(/^\uFEFF/, ""));
    if (Number.isSafeInteger(reportedAt) && Number.isSafeInteger(until) &&
        reportedAt > 0 && until > reportedAt && until <= 8.64e15) return { reportedAt, until };
  } catch { /* Optional local notice. Never infer maintenance from silence. */ }
  return null;
}

export function maintenanceTracker(notice: Notice | null) {
  return (info: Mt5SidecarInfo, now: number): Mt5SidecarInfo => {
    if (!notice || now < notice.reportedAt || !/pu[ -]?prime/i.test(info.account?.server ?? "")) return info;
    const status = brokerStatus(info, now);
    // A newer broker timestamp also prevents replaying the notice on restart.
    if (now >= notice.until || status === "live" ||
        (info.tick && info.tick.ts > notice.reportedAt && info.tick.ts <= now)) {
      notice = null;
      return info;
    }
    return status === "paused" ? { ...info, maintenanceUntil: notice.until } : info;
  };
}
