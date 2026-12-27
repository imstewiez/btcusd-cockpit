import { existsSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config";
import { createLogger, errorMessage } from "./logger";
import { createHubServer } from "./server";

const logger = createLogger("main");

async function main(): Promise<void> {
  const server = await createHubServer({ listen: { host: config.host, port: config.port } });
  const hasWeb = existsSync(join(config.webDist, "index.html"));
  logger.info(`cockpit hub on http://${config.host}:${config.port} (web: ${hasWeb ? "serving web/dist" : "not built — API only"})`);

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    logger.info(`shutdown requested (${signal})`);
    try {
      await server.close();
    } catch (err) {
      logger.warn(`shutdown error: ${errorMessage(err)}`);
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  if (process.send) {
    const beat = () => {
      if (process.connected && !closing) process.send?.("alive");
    };
    process.once("disconnect", () => void shutdown("launcher closed"));
    process.on("message", msg => { if (msg === "stop") void shutdown("launcher stop"); });
    beat();
    setInterval(beat, 5000).unref();
  }

  process.on("unhandledRejection", (reason) => {
    logger.error(`unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
  });
  process.on("uncaughtException", (err) => {
    logger.error(`uncaught exception: ${err.stack ?? err.message}`);
    process.exit(1);
  });

  const stats = setInterval(() => {
    const m = process.memoryUsage();
    logger.info(`rss=${Math.round(m.rss / 1_048_576)}MB heap=${Math.round(m.heapUsed / 1_048_576)}MB`);
  }, 5 * 60_000);
  stats.unref();
}

main().catch((err) => {
  logger.error(`fatal startup error: ${errorMessage(err)}`);
  process.exit((err as NodeJS.ErrnoException).code === "EADDRINUSE" ? 98 : 1);
});
