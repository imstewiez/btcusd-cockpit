import type { FeedStatus, SourceHealth } from "../../../shared/types";

interface Entry {
  source: string;
  label: string;
  status: FeedStatus;
  lastMessageAt: number | null;
  latencyMs: number | null;
  /** null = event-driven source; quiet periods never become "stale". */
  staleAfterMs: number | null;
  detail?: string;
}

/**
 * Tracks per-source liveness. A data source is "stale" when its last valid
 * message is older than its staleness window, even if the socket is still open.
 * Event-driven sources (staleAfterMs null) are ok while connected; their last
 * event age is still reported via ageMs / lastMessageAt.
 */
export class HealthRegistry {
  private entries = new Map<string, Entry>();

  register(source: string, label: string, staleAfterMs: number | null): void {
    if (this.entries.has(source)) return;
    this.entries.set(source, {
      source,
      label,
      status: "connecting",
      lastMessageAt: null,
      latencyMs: null,
      staleAfterMs,
      detail: undefined,
    });
  }

  /**
   * Transport connected. Event-driven sources are ok immediately (quiet
   * periods are normal); streaming sources stay "connecting" until their
   * first valid message arrives so an open socket with no data is never
   * reported as fresh.
   */
  setOpen(source: string): void {
    const e = this.entries.get(source);
    if (!e) return;
    if (e.staleAfterMs === null) {
      e.status = "ok";
      e.detail = undefined;
    } else {
      e.status = "connecting";
      e.detail = "Connected, awaiting first data";
    }
  }

  beat(source: string, opts: { receivedAt?: number; latencyMs?: number | null } = {}): void {
    const e = this.entries.get(source);
    if (!e) return;
    e.status = "ok";
    e.lastMessageAt = opts.receivedAt ?? Date.now();
    e.detail = undefined;
    if (opts.latencyMs !== undefined) {
      e.latencyMs =
        opts.latencyMs !== null && Number.isFinite(opts.latencyMs) ? Math.max(0, Math.round(opts.latencyMs)) : null;
    }
  }

  setState(source: string, status: FeedStatus, detail?: string): void {
    const e = this.entries.get(source);
    if (!e) return;
    e.status = status;
    e.detail = detail;
  }

  /** Mark a transport and all of its dependent sources as reconnecting. */
  setReconnecting(sources: string[], detail: string): void {
    for (const s of sources) this.setState(s, "reconnecting", detail);
  }

  isFresh(source: string, now = Date.now()): boolean {
    const e = this.entries.get(source);
    if (!e) return false;
    return this.effectiveStatus(e, now).status === "ok";
  }

  private effectiveStatus(e: Entry, now: number): { status: FeedStatus; detail?: string } {
    if (e.status === "ok" && e.staleAfterMs !== null) {
      if (e.lastMessageAt === null) {
        return { status: "stale", detail: "No valid data received yet" };
      }
      const age = now - e.lastMessageAt;
      if (age < -2000) return { status: "stale", detail: "Timestamp ahead of local clock" };
      if (age > e.staleAfterMs) {
        return { status: "stale", detail: `No data for ${(age / 1000).toFixed(1)}s` };
      }
    }
    return { status: e.status, detail: e.detail };
  }

  snapshot(now = Date.now()): SourceHealth[] {
    const out: SourceHealth[] = [];
    for (const e of this.entries.values()) {
      const { status, detail } = this.effectiveStatus(e, now);
      out.push({
        source: e.source,
        label: e.label,
        status,
        lastMessageAt: e.lastMessageAt,
        ageMs: e.lastMessageAt === null ? null : Math.max(0, now - e.lastMessageAt),
        latencyMs: e.latencyMs,
        staleAfterMs: e.staleAfterMs,
        ...(detail ? { detail } : {}),
      });
    }
    return out;
  }

  get(source: string, now = Date.now()): SourceHealth | undefined {
    return this.snapshot(now).find((h) => h.source === source);
  }
}
