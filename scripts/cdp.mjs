// Dev-only: headless Chrome CDP helper for layout screenshots and UI smoke checks.
// Usage: node scripts/cdp.mjs --url http://127.0.0.1:8787/ --w 1600 --h 1000 --out shot.png [--full] [--wait 5000] [--eval "js"] [--evalfile file.js]
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);

const url = arg("url", "http://127.0.0.1:8787/");
const width = Number(arg("w", "1600"));
const height = Number(arg("h", "1000"));
const out = arg("out", "shot.png");
const waitMs = Number(arg("wait", "5000"));
const evalCode = arg("evalfile", null) ? readFileSync(arg("evalfile"), "utf8") : arg("eval", null);
const full = flag("full");
const chromePath = arg("chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "cdp-prof-"));

const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);

let browserWs = null;
const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  const timer = setTimeout(() => reject(new Error("Chrome did not report DevTools endpoint")), 15000);
  chrome.stderr.on("data", (d) => {
    buf += d.toString();
    const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
    if (m) {
      clearTimeout(timer);
      resolve(m[1]);
    }
  });
  chrome.on("exit", (code) => reject(new Error(`Chrome exited early (${code}): ${buf.slice(0, 400)}`)));
});
browserWs = wsUrl;
const port = new URL(wsUrl).port;

async function connectPage() {
  for (let i = 0; i < 50; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const page = list.find((t) => t.type === "page");
    if (page) return page;
    await sleep(100);
  }
  throw new Error("no page target");
}

const target = await connectPage();
const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
await new Promise((res, rej) => {
  ws.once("open", res);
  ws.once("error", rej);
});
let seq = 0;
const pending = new Map();
const events = [];
ws.on("message", (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  } else if (msg.method) {
    events.push(msg);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url });
await sleep(waitMs);

const consoleErrors = events
  .filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && e.params.entry.level === "error"))
  .map((e) =>
    e.method === "Runtime.exceptionThrown"
      ? `EXCEPTION: ${e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text}`
      : `LOG ${e.params.entry.level}: ${e.params.entry.text} ${e.params.entry.url ?? ""}`,
  );

let evalResult = null;
if (evalCode) {
  const r = await send("Runtime.evaluate", { expression: `(async () => { ${evalCode} })()`, awaitPromise: true, returnByValue: true });
  evalResult = r.result?.value ?? r.result?.description ?? null;
  if (r.exceptionDetails) evalResult = { exception: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text };
  await sleep(400);
}

const metrics = await send("Runtime.evaluate", {
  expression: "JSON.stringify({w: innerWidth, h: innerHeight, scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight})",
  returnByValue: true,
});
const dims = JSON.parse(metrics.result.value);

const shotParams = { format: "png" };
if (full) {
  shotParams.captureBeyondViewport = true;
  shotParams.clip = { x: 0, y: 0, width: dims.scrollW, height: Math.min(dims.scrollH, 8000), scale: 1 };
}
const shot = await send("Page.captureScreenshot", shotParams);
writeFileSync(out, Buffer.from(shot.data, "base64"));

const summary = { out, dims, consoleErrors, evalResult };
console.log(JSON.stringify(summary, null, 2));

ws.close();
chrome.kill();
await sleep(300);
try {
  rmSync(profile, { recursive: true, force: true });
} catch {
  // ignore locked temp files
}
process.exit(0);
