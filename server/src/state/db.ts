import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface SampleRow {
  ts: number;
  value: number;
}

/** Local SQLite persistence for settings and downsampled metric history. */
export class CockpitDb {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS samples (
        metric TEXT NOT NULL,
        ts INTEGER NOT NULL,
        value REAL NOT NULL,
        PRIMARY KEY (metric, ts)
      );
      CREATE INDEX IF NOT EXISTS idx_samples_metric_ts ON samples(metric, ts);
      CREATE TABLE IF NOT EXISTS lab (
        kind TEXT NOT NULL, ts INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(kind,ts)
      );
    `);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }

  loadSettingsRaw(): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'cockpit'").get() as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  saveSettings(raw: unknown): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES ('cockpit', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(JSON.stringify(raw));
  }

  insertSample(metric: string, ts: number, value: number): void {
    if (!Number.isFinite(ts) || !Number.isFinite(value)) return;
    this.db
      .prepare(
        `INSERT INTO samples (metric, ts, value) VALUES (?, ?, ?)
         ON CONFLICT(metric, ts) DO UPDATE SET value = excluded.value`,
      )
      .run(metric, Math.round(ts), value);
  }

  /** Ascending samples with ts >= sinceTs. */
  loadSamples(metric: string, sinceTs: number, limit = 5000): SampleRow[] {
    const rows = this.db
      .prepare(
        `SELECT ts, value FROM samples WHERE metric = ? AND ts >= ? ORDER BY ts DESC LIMIT ?`,
      )
      .all(metric, Math.round(sinceTs), limit) as unknown as SampleRow[];
    return rows.reverse();
  }

  pruneSamples(metric: string, olderThanTs: number): void {
    this.db.prepare("DELETE FROM samples WHERE metric = ? AND ts < ?").run(metric, Math.round(olderThanTs));
  }

  record(kind:string,rows:{ts:number;value:unknown}[]) {
    if(!rows.length)return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stmt=this.db.prepare("INSERT INTO lab(kind,ts,payload) VALUES(?,?,?) ON CONFLICT(kind,ts) DO UPDATE SET payload=excluded.payload");
      for(const row of rows)stmt.run(kind,row.ts,JSON.stringify(row.value));
      this.db.exec("COMMIT");
    }catch(error){this.db.exec("ROLLBACK");throw error;}
  }

  journal<T>(kind:string,since:number,limit=12000):T[]{
    const data=this.db.prepare("SELECT payload FROM lab WHERE kind=? AND ts>=? ORDER BY ts DESC LIMIT ?")
      .all(kind,since,limit) as unknown as {payload:string}[];
    return data.reverse().map(row=>JSON.parse(row.payload) as T);
  }

  expireLab(since:number) {
    this.db.prepare("DELETE FROM lab WHERE kind IN ('M1','M5','walls') AND ts<?").run(since);
  }
}
