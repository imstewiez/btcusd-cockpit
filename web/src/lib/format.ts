const formats = new Map<number, Intl.NumberFormat>();
export function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  let format = formats.get(digits);
  if (!format) {
    format = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    formats.set(digits,format);
  }
  return format.format(v);
}

export function fmtSigned(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : "-"}${fmtNum(Math.abs(v), digits)}`;
}

export function fmtPrice(v: number | null | undefined): string {
  return fmtNum(v, 2);
}

export function fmtUsd(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v < 0 ? "-" : ""}$${fmtNum(Math.abs(v), digits)}`;
}

export function fmtUsdSigned(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : "-"}$${fmtNum(Math.abs(v), digits)}`;
}

/** Compact USD: $1.23B / $12.3M / $842.1k / $512 */
export function fmtUsdCompact(v: number | null | undefined, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = v < 0 ? "-" : signed ? "+" : "";
  const a = Math.abs(v);
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}k`;
  return `${sign}$${a.toFixed(0)}`;
}

export function fmtBtc(v: number | null | undefined, digits = 3): string {
  return fmtNum(v, digits);
}

export function fmtBtcSigned(v: number | null | undefined, digits = 3): string {
  return fmtSigned(v, digits);
}

export function fmtPctSigned(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${fmtSigned(v, digits)}%`;
}

export function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${fmtNum(v, digits)}%`;
}

export function fmtAgeMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
  return `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
}

export function fmtCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "00:00:00";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function fmtUtcTime(ms: number | null | undefined, withSeconds = true): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const iso = new Date(ms).toISOString();
  return withSeconds ? `${iso.slice(11, 19)} UTC` : `${iso.slice(11, 16)} UTC`;
}

export function toneClass(v: number | null | undefined, neutralBand = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "tone-neutral";
  if (v > neutralBand) return "tone-up";
  if (v < -neutralBand) return "tone-down";
  return "tone-neutral";
}

/** Short health label for compact feed pills. */
export function shortSourceLabel(source: string): string {
  switch (source) {
    case "coinbase_spot":
      return "Coinbase spot";
    case "coinbase_book":
      return "Coinbase book";
    case "binance":
      return "Binance perp";
    case "binance_liq":
      return "Binance liq";
    case "bybit":
      return "Bybit perp";
    case "bybit_liq":
      return "Bybit liq";
    case "deribit":
      return "Deribit DVOL";
    default:
      return source;
  }
}
