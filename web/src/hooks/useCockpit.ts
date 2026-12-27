import { useEffect, useState } from "react";
import { CANDLE_LIMITS, TIMEFRAMES } from "../../../shared/timeframes";
import type { Candle, DashboardState, ServerMessage, StatePatch, Timeframe } from "../../../shared/types";

export interface CockpitView {
  snapshot: DashboardState | null;
  candles: Record<Timeframe, Candle[]>;
  vwap: Record<Timeframe, (number | null)[]>;
  connected: boolean;
  lastMessageAt: number | null;
  reconnectAttempt: number;
  /** Bumped on every full snapshot/candles replacement (for chart full reloads). */
  dataVersion: number;
}

type CandleMap = Record<Timeframe, Candle[]>;
type VwapMap = Record<Timeframe, (number | null)[]>;

function emptyCandles(): CandleMap {
  return { M1: [], M5: [], M15: [], H1: [], D1: [] };
}

function emptyVwap(): VwapMap {
  return { M1: [], M5: [], M15: [], H1: [], D1: [] };
}

function cloneCandles(src: Record<Timeframe, Candle[]>): CandleMap {
  return {
    M1: [...src.M1],
    M5: [...src.M5],
    M15: [...src.M15],
    H1: [...src.H1],
    D1: [...src.D1],
  };
}

function cloneVwap(src: Record<Timeframe, (number | null)[]>): VwapMap {
  return {
    M1: [...src.M1],
    M5: [...src.M5],
    M15: [...src.M15],
    H1: [...src.H1],
    D1: [...src.D1],
  };
}

function applyPatch(
  view: { snapshot: DashboardState; candles: CandleMap; vwap: VwapMap },
  patch: StatePatch,
): { snapshot: DashboardState; candles: CandleMap; vwap: VwapMap } {
  const { lastCandles, lastVwap, depthSample, ...rest } = patch;
  const snapshot: DashboardState = { ...view.snapshot, ...rest };
  if(depthSample && depthSample.ts > (snapshot.depthHistory?.at(-1)?.ts ?? 0)) {
    snapshot.depthHistory=[...(snapshot.depthHistory??[]).slice(-719),depthSample];
  }
  let candles = view.candles;
  let vwap = view.vwap;
  let candlesCloned = false;
  let vwapCloned = false;

  for (const tf of TIMEFRAMES) {
    const c = lastCandles?.[tf];
    if (!c) continue;
    const prevArr = candles[tf];
    const last = prevArr[prevArr.length - 1];
    let nextArr: Candle[];
    let trimmed = 0;
    if (!last || c.time > last.time) {
      nextArr = [...prevArr, c];
      const max = (CANDLE_LIMITS[tf] ?? 300) + 20;
      if (nextArr.length > max) {
        trimmed = nextArr.length - max;
        nextArr.splice(0, trimmed);
      }
    } else if (c.time === last.time) {
      nextArr = [...prevArr.slice(0, -1), c];
    } else {
      continue; // older bar than what we already display
    }
    if (!candlesCloned) {
      candles = { ...candles };
      candlesCloned = true;
    }
    candles[tf] = nextArr;

    // Keep VWAP aligned by index when old bars were trimmed from the front,
    // even if this patch carries no VWAP value for the timeframe.
    const hasVwap = lastVwap !== undefined && tf in lastVwap;
    if (trimmed > 0 || hasVwap) {
      const va = [...vwap[tf]];
      if (trimmed > 0) va.splice(0, trimmed);
      if (hasVwap) {
        const serverVwap = lastVwap[tf] ?? null;
        const idx = nextArr.length - 1;
        while (va.length < idx) va.push(null);
        if (va.length === idx) va.push(serverVwap);
        else va[idx] = serverVwap;
      }
      if (va.length > nextArr.length) va.length = nextArr.length;
      if (!vwapCloned) {
        vwap = { ...vwap };
        vwapCloned = true;
      }
      vwap[tf] = va;
    }
  }
  return { snapshot, candles, vwap };
}

/**
 * Single WebSocket connection to the local hub: snapshot on connect, then
 * coalesced patches (~1–4 Hz). Auto-reconnects with backoff; on reconnect the
 * fresh snapshot replaces local state (no stale merge). No fake data: before
 * the first snapshot `snapshot` is null.
 */
export function useCockpit(): CockpitView {
  const [view, setView] = useState<{ snapshot: DashboardState | null; candles: CandleMap; vwap: VwapMap }>({
    snapshot: null,
    candles: emptyCandles(),
    vwap: emptyVwap(),
  });
  const [connected, setConnected] = useState(false);
  const [lastMessageAt, setLastMessageAt] = useState<number | null>(null);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [dataVersion, setDataVersion] = useState(0);

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;
    let synchronized = false;
    let lastServerTime = 0;
    let dataReceived = Date.now();

    const clearTimers = (): void => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const scheduleReconnect = (): void => {
      if (disposed) return;
      const delay = Math.min(5_000, 400 * 2 ** Math.min(attempt, 4)) + Math.floor(Math.random() * 250);
      attempt += 1;
      setReconnectAttempt(attempt);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const handleMessage = (ev: MessageEvent): void => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        ws?.close();
        return;
      }
      const now = Date.now();
      if (!synchronized && msg.type !== "snapshot") return;
      if (msg.type === "snapshot" || msg.type === "patch") {
        // A patch may omit unchanged books, tape or settings. Once we miss
        // a frame, no later patch can repair the stream without a snapshot.
        const ts = msg.data.serverTime;
        if (!Number.isFinite(ts) || now-ts > 5000 || ts-now > 2000 || ts < lastServerTime) {
          synchronized = false;
          setConnected(false);
          ws?.close();
          return;
        }
        lastServerTime = ts;
        dataReceived = now;
        setLastMessageAt(now);
      }
      if (msg.type === "snapshot") {
        synchronized = true;
        attempt = 0;
        setReconnectAttempt(0);
        setConnected(true);
        const d = msg.data;
        setView({ snapshot: d, candles: cloneCandles(d.candles), vwap: cloneVwap(d.vwap) });
        setDataVersion((v) => v + 1);
      } else if (msg.type === "patch") {
        setView((prev) => {
          if (!prev.snapshot) return prev;
          return applyPatch({ snapshot: prev.snapshot, candles: prev.candles, vwap: prev.vwap }, msg.data);
        });
      } else if (msg.type === "candles") {
        setView((prev) => {
          if (!prev.snapshot) return prev;
          const tf = msg.data.tf;
          return {
            snapshot: prev.snapshot,
            candles: { ...prev.candles, [tf]: msg.data.candles },
            vwap: { ...prev.vwap, [tf]: msg.data.vwap },
          };
        });
        setDataVersion((v) => v + 1);
      } else if (msg.type === "pong") {
        // heartbeat only; latency is intentionally not shown in the UI
      }
    };

    const connect = (): void => {
      if (disposed) return;
      const proto = window.location.protocol === "https:" ? "wss" : "ws";
      let socket: WebSocket;
      try {
        socket = new WebSocket(`${proto}://${window.location.host}/ws`);
      } catch {
        setConnected(false);
        scheduleReconnect();
        return;
      }
      ws = socket;
      synchronized = false;
      lastServerTime = 0;
      dataReceived = Date.now();
      socket.onopen = () => {
        if (disposed || ws !== socket) {
          socket.close();
          return;
        }
        setLastMessageAt(null);
        if (pingTimer !== null) window.clearInterval(pingTimer);
        const sendPing = (): void => {
          if (ws === socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          }
        };
        // Keep the socket active independently of data freshness.
        sendPing();
        pingTimer = window.setInterval(sendPing, 5_000);
      };
      socket.onmessage = (ev) => {
        if (ws === socket && socket.readyState === WebSocket.OPEN) handleMessage(ev);
      };
      socket.onerror = () => {
        if (ws !== socket) return;
        try {
          socket.close();
        } catch {
          // ignore
        }
      };
      socket.onclose = () => {
        if (ws !== socket) return;
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        setConnected(false);
        if (!disposed) scheduleReconnect();
      };
    };

    const checkSocket = () => {
      if (disposed || !ws || reconnectTimer !== null || Date.now()-dataReceived < 8_000) return;
      // Handles a half-open connection, including pongs with no market patches.
      const previous = ws;
      ws = null;
      clearTimers();
      previous.close();
      setConnected(false);
      scheduleReconnect();
    };
    const watchdog = window.setInterval(checkSocket, 2000);
    document.addEventListener("visibilitychange", checkSocket);
    connect();
    return () => {
      disposed = true;
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", checkSocket);
      clearTimers();
      if (ws) {
        try {
          ws.onclose = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onopen = null;
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  return { ...view, connected, lastMessageAt, reconnectAttempt, dataVersion };
}
