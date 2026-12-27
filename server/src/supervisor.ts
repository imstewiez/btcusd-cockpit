import { fork, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { config } from "./config";

// Only supervise the child this launcher owns. No system service or login task.
const bind = { host: config.host, port: config.port };
const address = "http://" + bind.host + ":" + bind.port;
let stopping = false;
let child: ChildProcess | undefined;
let timer: NodeJS.Timeout | undefined;
let failures = 0;

function start() {
  if (stopping) return;
  const proc = fork(new URL("./index.ts", import.meta.url), [], {
    cwd: config.rootDir, execArgv: ["--import", "tsx"], windowsHide: true,
  });
  child = proc;
  const launched = Date.now();
  let lastBeat = launched;
  let ready = false;
  proc.on("message", msg => {
    if (msg === "alive") {
      lastBeat = Date.now();
      if (!ready) console.log("Nexus ready at " + address);
      ready = true;
    }
  });
  const watch = setInterval(() => {
    // Following sleep, allow the child time to send a new heartbeat before restarting.
    if (Date.now() - lastBeat <= 45_000) return;
    const before = lastBeat;
    setTimeout(() => {
      if (!stopping && proc === child && lastBeat === before) {
        console.warn("Nexus hub stopped responding. Restarting.");
        proc.kill();
      }
    }, 5000).unref();
  }, 10_000);
  proc.on("error", err => console.error("Nexus child error", err.message));
  proc.once("close", code => {
    clearInterval(watch);
    child = undefined;
    if (stopping || code === 0) return;
    if (code === 98) {
      console.error("Nexus port already in use at " + address);
      process.exitCode = 1;
      return;
    }
    if (ready && Date.now() - launched > 60_000) failures = 0;
    const delay = Math.min(30, 2 ** Math.min(failures++, 5));
    console.warn("Nexus hub exited. Restarting in " + delay + "s.");
    timer = setTimeout(start, delay * 1000);
  });
}

function shutdown() {
  stopping = true;
  clearTimeout(timer);
  if (child?.connected) child.send("stop");
  setTimeout(() => child?.kill(), 8000).unref();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

// Check before starting any exchange connection or opening the local database.
const probe = createServer();
probe.once("error", error => {
  console.error("Cannot start a second listener at " + address + ". " + error.message);
  process.exitCode = 1;
});
probe.listen(bind, () => probe.close(start));
