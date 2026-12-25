import { ChartPanel } from "./components/ChartPanel";
import { DecisionStrip } from "./components/DecisionStrip";
import { HealthStrip } from "./components/HealthStrip";
import { OrderFlowPanel } from "./components/OrderFlowPanel";
import { PositioningCards } from "./components/PositioningCards";
import { TopBar } from "./components/TopBar";
import { useCockpit } from "./hooks/useCockpit";
import { useNow } from "./hooks/useNow";

export default function App() {
  const { snapshot, candles, vwap, connected, rttMs, lastMessageAt, reconnectAttempt, dataVersion } = useCockpit();
  const now = useNow(500);

  if (!snapshot) {
    return (
      <div className="boot">
        <div className="boot-card">
          <div className="boot-symbol">BTCUSD</div>
          <div className="boot-title">INTRADAY COCKPIT</div>
          <div className="boot-status">
            <span className={`dot ${connected ? "dot-ok" : "dot-idle"}`} /> {connected ? "Connected — waiting for first snapshot…" : "Connecting to local hub…"}
          </div>
          {reconnectAttempt > 0 && (
            <div className="boot-hint">
              Local hub unreachable (attempt {reconnectAttempt}). Start it with <code>npm run dev</code> or <code>npm start</code>, then this page reconnects automatically.
            </div>
          )}
          <div className="boot-note">Read-only · advisory only · no fake data: values appear once the hub receives live feeds.</div>
        </div>
      </div>
    );
  }

  const hubStale = connected && lastMessageAt !== null && now - lastMessageAt > 5_000;
  const mt5Live = snapshot.mt5.available;
  const mt5RefPrice = snapshot.mt5Equivalent?.price ?? snapshot.reference?.price ?? null;

  return (
    <div className="app">
      <TopBar state={snapshot} connected={connected} hubStale={hubStale} rttMs={rttMs} nowMs={now} />
      <HealthStrip state={snapshot} connected={connected} />

      {!connected && (
        <div className="top-banner banner-err" role="alert">
          HUB DISCONNECTED — reconnecting{reconnectAttempt > 0 ? ` (attempt ${reconnectAttempt})` : ""}. Showing the last received state; prices and metrics may be stale until the connection returns.
        </div>
      )}
      {connected && hubStale && (
        <div className="top-banner banner-warn" role="alert">
          HUB NOT UPDATING — no message for {Math.round((now - (lastMessageAt ?? now)) / 1000)}s. Treat all values as stale.
        </div>
      )}

      <main className="layout">
        <div className="left-col">
          <ChartPanel state={snapshot} candles={candles} vwap={vwap} dataVersion={dataVersion} />
          <OrderFlowPanel state={snapshot} />
          <section className="flow-zone pos-zone" aria-label="Liquidations and order book">
            <PositioningCards state={snapshot} />
          </section>
        </div>

        <DecisionStrip
          serverTime={snapshot.serverTime}
          settings={snapshot.settings}
          tags={snapshot.regimeTags}
          mt5={snapshot.mt5}
          mt5Live={mt5Live}
          mt5RefPrice={mt5RefPrice}
        />
      </main>

      <footer className="app-foot">
        <span><strong>Advisory only.</strong> Read-only market data; this app cannot place, modify, or close orders. Not financial advice — no signal, prediction, or profit claim.</span>
        <span className="foot-sep">·</span>
        <span>Liquidations are observed partial samples. Aggressive flow and OI are venue-specific (single venue each). Spot candles come from Coinbase BTC-USD; the current bucket can briefly undercount right after startup. Local hub only.</span>
      </footer>
    </div>
  );
}
