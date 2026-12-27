export interface HistoryPoint {
  ts: number;
  value: number;
}

export type HistoryMetric = "dvol" | "oi" | "funding" | "oi_total";

export async function fetchHistory(metric: HistoryMetric, hours = 24): Promise<HistoryPoint[] | null> {
  try {
    const res = await fetch(`/api/history?metric=${metric}&hours=${hours}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { points?: HistoryPoint[] };
    return Array.isArray(json.points) ? json.points : null;
  } catch {
    return null;
  }
}
