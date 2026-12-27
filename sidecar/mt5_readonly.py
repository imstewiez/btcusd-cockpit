#!/usr/bin/env python3
"""Read-only MetaTrader 5 sidecar for the BTCUSD Intraday Cockpit.

Prints ONE JSON object per snapshot on stdout:
  * default (one-shot): read once, print one line, exit;
  * --watch [--interval-ms N]: keep one terminal connection open and print
    one JSON line every N ms (default 2000) until stopped.

The hub runs the --watch mode so the slow MetaTrader5 Python import / terminal
handshake is paid once instead of on every poll, avoiding import-time spikes
turning into bogus "MT5 offline" flicker.

Invoked by the local hub (server/src/mt5.ts) with --symbol and optional
--terminal.

SAFETY CONTRACT (do not extend without revisiting the project rules):
  * This script only READS terminal state: account_info, symbol_info,
    symbol_info_tick and positions_get.
  * It never places, modifies, closes or cancels anything. There are no
    trading or order-management calls in this repository.
  * Output is informational only and is never used to trade automatically.

Requires a running MT5 terminal logged into the target account and the
official `MetaTrader5` Python package (Windows only).
"""

from __future__ import annotations

import argparse
import json
import sys
import time

# Always emit UTF-8 regardless of the Windows console code page (symbol
# descriptions outside BTCUSD may contain non-ASCII characters).
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


# Official MetaTrader5 constants: RETAIL_NETTING=0, EXCHANGE=1, RETAIL_HEDGING=2.
MARGIN_MODE = {
    0: "retail netting",
    1: "exchange",
    2: "retail hedging",
}


def now_ms() -> int:
    return int(time.time() * 1000)


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def unavailable_payload(detail: str) -> dict:
    return {"available": False, "ts": now_ms(), "detail": detail}


def fnum(value):
    try:
        v = float(value)
        return v if v == v and abs(v) != float("inf") else None
    except (TypeError, ValueError):
        return None


def build_snapshot(mt5, symbol_name: str) -> dict:
    """Read one snapshot from an initialized terminal. Never raises."""
    try:
        info = mt5.account_info()
        if info is None:
            code, msg = mt5.last_error()
            return unavailable_payload(f"account_info unavailable ({code}): {msg}")

        account = {
            "login": int(getattr(info, "login", 0)),
            "server": str(getattr(info, "server", "")),
            "currency": str(getattr(info, "currency", "")),
            "balance": fnum(getattr(info, "balance", None)),
            "equity": fnum(getattr(info, "equity", None)),
            "leverage": int(getattr(info, "leverage", 0) or 0),
            "marginMode": MARGIN_MODE.get(int(getattr(info, "margin_mode", -1) or -1), "unknown"),
        }
        if account["balance"] is None or account["equity"] is None:
            return unavailable_payload("account_info returned incomplete balance/equity")

        symbol = None
        sym = mt5.symbol_info(symbol_name)
        if sym is not None:
            tick_size = fnum(getattr(sym, "trade_tick_size", None)) or fnum(getattr(sym, "point", None))
            symbol = {
                "name": str(getattr(sym, "name", symbol_name)),
                "description": str(getattr(sym, "description", "") or ""),
                "digits": int(getattr(sym, "digits", 0) or 0),
                "tickSize": tick_size,
                "tickValue": fnum(getattr(sym, "trade_tick_value", None)),
                "contractSize": fnum(getattr(sym, "trade_contract_size", None)),
                "volumeMin": fnum(getattr(sym, "volume_min", None)),
                "volumeMax": fnum(getattr(sym, "volume_max", None)),
                "volumeStep": fnum(getattr(sym, "volume_step", None)),
                "spreadPoints": fnum(getattr(sym, "spread", None)),
            }
            if (
                symbol["tickSize"] is None
                or symbol["tickValue"] is None
                or symbol["contractSize"] is None
                or symbol["volumeMin"] is None
                or symbol["volumeMax"] is None
                or symbol["volumeStep"] is None
            ):
                symbol = None

        tick_info = None
        tick = mt5.symbol_info_tick(symbol_name)
        if tick is not None:
            bid = fnum(getattr(tick, "bid", None))
            ask = fnum(getattr(tick, "ask", None))
            ts = int(getattr(tick, "time_msc", 0) or 0)
            if not ts:
                ts = int((getattr(tick, "time", 0) or 0)) * 1000
            if bid and ask and bid > 0 and ask >= bid and ts > 0:
                tick_info = {"bid": bid, "ask": ask, "ts": ts}

        positions = mt5.positions_get(symbol=symbol_name)
        # None means the read failed; report null rather than fabricating zero.
        positions_count = len(positions) if positions is not None else None

        return {
            "available": True,
            "ts": now_ms(),
            "account": account,
            "symbol": symbol,
            "tick": tick_info,
            "positionsCount": positions_count,
        }
    except Exception as exc:
        return unavailable_payload(f"MT5 read failed: {type(exc).__name__}: {exc}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only MT5 state snapshot")
    parser.add_argument("--symbol", default="BTCUSD")
    parser.add_argument("--terminal", default="")
    parser.add_argument("--watch", action="store_true", help="Keep running and emit one JSON line per interval")
    parser.add_argument("--interval-ms", type=int, default=2000, help="Watch interval in milliseconds (250..60000)")
    args = parser.parse_args()
    interval_s = max(0.25, min(60.0, args.interval_ms / 1000.0))

    try:
        import MetaTrader5 as mt5  # type: ignore
    except Exception as exc:  # pragma: no cover - depends on operator machine
        emit(
            unavailable_payload(
                "Python 'MetaTrader5' package not installed "
                f"({type(exc).__name__}). Install it with: pip install MetaTrader5"
            )
        )
        return 0

    init_kwargs = {"timeout": 4000}
    if args.terminal:
        init_kwargs["path"] = args.terminal

    if not args.watch:
        try:
            ok = mt5.initialize(**init_kwargs)
        except Exception as exc:
            emit(unavailable_payload(f"MT5 initialize failed: {type(exc).__name__}: {exc}"))
            return 0
        if not ok:
            code, msg = mt5.last_error()
            emit(unavailable_payload(f"MT5 initialize failed ({code}): {msg}. Is the terminal running and logged in?"))
            return 0
        try:
            emit(build_snapshot(mt5, args.symbol))
        finally:
            try:
                mt5.shutdown()
            except Exception:
                pass
        return 0

    initialized = False
    try:
        while True:
            if not initialized:
                try:
                    initialized = bool(mt5.initialize(**init_kwargs))
                except Exception as exc:
                    emit(unavailable_payload(f"MT5 initialize failed: {type(exc).__name__}: {exc}"))
                else:
                    if not initialized:
                        code, msg = mt5.last_error()
                        emit(
                            unavailable_payload(
                                f"MT5 initialize failed ({code}): {msg}. Is the terminal running and logged in?"
                            )
                        )
                if not initialized:
                    time.sleep(interval_s)
                    continue

            payload = build_snapshot(mt5, args.symbol)
            emit(payload)
            if not payload.get("available"):
                # Read failure: drop the connection and re-initialize next tick.
                try:
                    mt5.shutdown()
                except Exception:
                    pass
                initialized = False
            time.sleep(interval_s)
    except KeyboardInterrupt:
        pass
    finally:
        if initialized:
            try:
                mt5.shutdown()
            except Exception:
                pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
