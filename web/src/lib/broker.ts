import { brokerStatus } from "../../../shared/research";
import type { Mt5SidecarInfo } from "../../../shared/types";

export function brokerView(mt: Mt5SidecarInfo, now: number) {
  const status = brokerStatus(mt, now);
  switch (status) {
    case "maintenance": {
      const end = new Date(mt.maintenanceUntil!).toISOString().slice(11, 16);
      return { status, label: "PU Prime maint.", detail: "PU Prime maintenance reported · estimated end " + end + " UTC. Waiting for fresh BTCUSD quotes." };
    }
    case "paused": return { status, label: "Broker paused", detail: "MT5 bridge responding. No fresh BTCUSD quotes. The broker server may be offline, under maintenance or disconnected from MT5. Cause unconfirmed." };
    case "bridge_offline": return { status, label: "MT5 unavailable", detail: "MT5 bridge unavailable. Broker status unknown." };
    case "invalid": return { status, label: "Invalid quote", detail: "BTCUSD quote or timestamp failed validation." };
    case "live": return { status, label: "Fresh", detail: "MT5 account and broker quotes" };
  }
}
