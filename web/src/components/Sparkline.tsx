import { useEffect, useRef, useState } from "react";

export interface SparkPoint {
  ts: number;
  value: number;
}

interface SparklineProps {
  points: SparkPoint[];
  color: string;
  height?: number;
  emptyLabel?: string;
}

function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1] as string, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Lightweight Canvas 2D sparkline (no chart lib). Handles DPR + resize. */
export function Sparkline({ points, color, height = 44, emptyLabel = "collecting samples…" }: SparklineProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    measure();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    } else {
      window.addEventListener("resize", measure);
    }
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const w = width;
    const h = height;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pts = points.filter((p) => Number.isFinite(p.value));
    if (pts.length < 2) return;

    let min = Infinity;
    let max = -Infinity;
    for (const p of pts) {
      if (p.value < min) min = p.value;
      if (p.value > max) max = p.value;
    }
    const span = max - min;
    const padY = 4;
    const innerH = h - padY * 2;
    const x = (i: number): number => (i / (pts.length - 1)) * (w - 2) + 1;
    const y = (v: number): number => (span > 0 ? padY + (1 - (v - min) / span) * innerH : h / 2);

    // Area fill
    ctx.beginPath();
    pts.forEach((p, i) => {
      const px = x(i);
      const py = y(p.value);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    const lastX = x(pts.length - 1);
    ctx.lineTo(lastX, h);
    ctx.lineTo(x(0), h);
    ctx.closePath();
    const fill = ctx.createLinearGradient(0, padY, 0, h);
    fill.addColorStop(0, withAlpha(color, 0.28));
    fill.addColorStop(1, withAlpha(color, 0.02));
    ctx.fillStyle = fill;
    ctx.fill();

    // Line
    ctx.beginPath();
    pts.forEach((p, i) => {
      const px = x(i);
      const py = y(p.value);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // Last point marker
    const last = pts[pts.length - 1];
    if (last) {
      ctx.beginPath();
      ctx.arc(lastX, y(last.value), 2.2, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
  }, [points, width, color, height]);

  const hasData = points.filter((p) => Number.isFinite(p.value)).length >= 2;

  return (
    <div className="spark" ref={wrapRef} style={{ height }}>
      <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} aria-hidden="true" />
      {!hasData && <div className="spark-empty">{emptyLabel}</div>}
    </div>
  );
}
