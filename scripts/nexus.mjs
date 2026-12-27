// Read-only handoff. Never print account data, URLs from git, or raw server responses.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();
const [branch, ...changes] = git("status", "--short", "--branch").split(/\r?\n/);
console.log(branch, git("rev-parse", "--short", "HEAD"), "| changes:", changes.length);
console.log(process.version, "| deps:", existsSync(new URL("../node_modules/typescript/package.json", import.meta.url)) ? "TypeScript installed" : "check install");
try {
  const res = await fetch("http://127.0.0.1:8787/api/health", {
    signal: AbortSignal.timeout(2000), redirect: "error"
  });
  if (!res.ok) throw new Error();
  const { hub, coverage, sources, serverTime } = await res.json();
  if (!Array.isArray(sources) || !Number.isFinite(serverTime) ||
      Math.abs(Date.now() - serverTime) > 10000) throw new Error();
  const issues = sources.filter(s => s.status !== "ok");
  const clean = s => String(s ?? "unknown").replace(/[^a-z0-9_-]/gi, "").slice(0, 40);
  console.log("Hub RSS", Number(hub.rssMb), "MB | broker", clean(coverage?.broker?.status),
    "| sources OK", sources.length - issues.length + "/" + sources.length);
  if (issues.length) console.log(issues.slice(0, 5).map(s => clean(s.source) + "=" + clean(s.status)).join(" "));
} catch {
  console.log("No current Nexus health response on 8787. Check the listener before starting a hub.");
}
