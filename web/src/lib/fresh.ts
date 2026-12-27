import type { DashboardState, SourceHealth } from "../../../shared/types";

export function getHealth(state: DashboardState | null, source: string): SourceHealth | null {
  if (!state) return null;
  return state.health.find((h) => h.source === source) ?? null;
}

/** True when the backing source is currently streaming valid data. */
export function sourceLive(state: DashboardState | null, source: string): boolean {
  const h = getHealth(state, source);
  if (!h) return false;
  if (h.status !== "ok") return false;
  if (h.staleAfterMs === null) return true;
  return h.ageMs !== null && h.ageMs <= h.staleAfterMs;
}

/** Flow is stale if its feed is down or the last taker trade is too old. */
export function flowFresh(state: DashboardState | null): boolean {
  if (!state) return false;
  const f = state.flow;
  if (f.ts === null) return false;
  if (state.serverTime - f.ts > 5_000 || f.ts > state.serverTime + 2_000) return false;
  return sourceLive(state, f.healthSource);
}
