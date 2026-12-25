import type { Settings } from "../../../shared/types";

export type PatchResult = { ok: true; settings: Settings } | { ok: false; error: string };

export async function patchSettings(patch: unknown): Promise<PatchResult> {
  try {
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = typeof json === "object" && json !== null && "error" in json ? String((json as { error: unknown }).error) : `HTTP ${res.status}`;
      return { ok: false, error: err };
    }
    return { ok: true, settings: json as Settings };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Hub unreachable" };
  }
}

export interface HistoryPoint {
  ts: number;
  value: number;
}

export async function fetchHistory(metric: "dvol" | "oi" | "funding", hours = 24): Promise<HistoryPoint[] | null> {
  try {
    const res = await fetch(`/api/history?metric=${metric}&hours=${hours}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { points?: HistoryPoint[] };
    return Array.isArray(json.points) ? json.points : null;
  } catch {
    return null;
  }
}
