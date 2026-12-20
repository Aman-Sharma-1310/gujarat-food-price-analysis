import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCsvObjects } from "./csv.ts";

export const APP_ROOT = process.env.APP_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DB_PATH = process.env.DB_PATH ?? path.join(APP_ROOT, "data", "gujarat_food_prices.db");
export const RESOURCE_DIR = process.env.RESOURCE_DIR ?? path.join(APP_ROOT, "backend", "resources");

const FILES = {
  retail: "BharatPrice_Gujarat_Retail_2019-2024.csv",
  wholesale: "BharatPrice_Gujarat_Wholesale_2019-2024.csv",
  matched: "BharatPrice_Gujarat_Matched_Comparison_2019-2024.csv",
  audit: "BharatPrice_Data_Audit_2019-2024.json",
};
const SEED_VERSION = "1";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS retail_prices (
  id INTEGER PRIMARY KEY,                 -- source row id (duplicate protection)
  date TEXT NOT NULL,
  state_name TEXT NOT NULL,
  state_code INTEGER,
  commodity TEXT NOT NULL,
  price REAL,                             -- original value, INR/kg (NULL = missing)
  price_unit TEXT NOT NULL DEFAULT 'INR/kg',
  price_inr_per_kg REAL,
  duplicate_date_commodity INTEGER NOT NULL DEFAULT 0,  -- source flag, rows are retained
  market_type TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wholesale_prices (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  state_name TEXT NOT NULL,
  state_code INTEGER,
  commodity TEXT NOT NULL,
  price REAL,                             -- original value, INR/quintal (NULL = missing)
  price_unit TEXT NOT NULL DEFAULT 'INR/quintal',
  price_inr_per_kg REAL,                  -- price / 100
  duplicate_date_commodity INTEGER NOT NULL DEFAULT 0,
  market_type TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS matched_comparison (
  date TEXT NOT NULL,
  commodity TEXT NOT NULL,
  price_inr_per_kg_retail REAL,
  price_inr_per_kg_wholesale REAL,
  state_name TEXT NOT NULL,
  retail_wholesale_gap_inr_per_kg REAL,
  gap_percent_of_wholesale REAL,
  UNIQUE (date, commodity)                -- duplicate protection
);
CREATE TABLE IF NOT EXISTS dataset_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_retail_date_commodity ON retail_prices(date, commodity);
CREATE INDEX IF NOT EXISTS idx_retail_commodity_date ON retail_prices(commodity, date);
CREATE INDEX IF NOT EXISTS idx_wholesale_date_commodity ON wholesale_prices(date, commodity);
CREATE INDEX IF NOT EXISTS idx_wholesale_commodity_date ON wholesale_prices(commodity, date);
CREATE INDEX IF NOT EXISTS idx_matched_date_commodity ON matched_comparison(date, commodity);
CREATE INDEX IF NOT EXISTS idx_matched_commodity_date ON matched_comparison(commodity, date);
`;

const num = (s: string | undefined): number | null => {
  if (s === undefined || s.trim() === "") return null; // missing stays NULL, never 0
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
};
const bool = (s: string | undefined) => (String(s).trim().toLowerCase() === "true" ? 1 : 0);

export interface SeedReport {
  seeded: boolean;
  reason: string;
  counts: Record<string, number>;
  ignoredDuplicates: Record<string, number>;
}

function readResource(name: string): string {
  const p = path.join(RESOURCE_DIR, name);
  if (!fs.existsSync(p)) throw new Error(`Missing bundled data file: ${p}`);
  return fs.readFileSync(p, "utf8");
}

function tableCounts(db: DatabaseSync) {
  const c = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  return { retail: c("retail_prices"), wholesale: c("wholesale_prices"), matched: c("matched_comparison") };
}

function getMeta(db: DatabaseSync, key: string): string | null {
  const r = db.prepare("SELECT value FROM dataset_metadata WHERE key = ?").get(key) as { value: string } | undefined;
  return r?.value ?? null;
}

/** Open the persistent DB and seed it from bundled CSV files only when needed. Idempotent across restarts. */
export function initDatabase(dbPath = DB_PATH): { db: DatabaseSync; report: SeedReport } {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);

  const audit = JSON.parse(readResource(FILES.audit));
  const expected = { retail: audit.retail.rows as number, wholesale: audit.wholesale.rows as number, matched: audit.matched_comparison.rows as number };
  const have = tableCounts(db);
  const seededOk =
    getMeta(db, "seed_version") === SEED_VERSION && getMeta(db, "seed_complete") === "1" &&
    have.retail === expected.retail && have.wholesale === expected.wholesale && have.matched === expected.matched;
  if (seededOk) {
    return { db, report: { seeded: false, reason: "Database already seeded; no import performed.", counts: have, ignoredDuplicates: {} } };
  }

  const reason = have.retail + have.wholesale + have.matched === 0 ? "Empty database: first-time seed." : "Incomplete/outdated seed detected: re-importing inside one transaction.";
  const retail = parseCsvObjects(readResource(FILES.retail));
  const wholesale = parseCsvObjects(readResource(FILES.wholesale));
  const matched = parseCsvObjects(readResource(FILES.matched));
  const ignored = { retail: 0, wholesale: 0, matched: 0 };

  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM retail_prices; DELETE FROM wholesale_prices; DELETE FROM matched_comparison; DELETE FROM dataset_metadata;");
    const insPrice = (table: string, unit: string) =>
      db.prepare(`INSERT OR IGNORE INTO ${table} (id,date,state_name,state_code,commodity,price,price_unit,price_inr_per_kg,duplicate_date_commodity,market_type) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const insR = insPrice("retail_prices", "INR/kg");
    const insW = insPrice("wholesale_prices", "INR/quintal");
    for (const r of retail) {
      const res = insR.run(Number(r.id), r.date, r.state_name, num(r.state_code), r.commodity, num(r.price), "INR/kg", num(r.price_inr_per_kg), bool(r.duplicate_date_commodity), r.market_type);
      if (Number(res.changes) === 0) ignored.retail++;
    }
    for (const r of wholesale) {
      const res = insW.run(Number(r.id), r.date, r.state_name, num(r.state_code), r.commodity, num(r.price), "INR/quintal", num(r.price_inr_per_kg), bool(r.duplicate_date_commodity), r.market_type);
      if (Number(res.changes) === 0) ignored.wholesale++;
    }
    const insM = db.prepare("INSERT OR IGNORE INTO matched_comparison (date,commodity,price_inr_per_kg_retail,price_inr_per_kg_wholesale,state_name,retail_wholesale_gap_inr_per_kg,gap_percent_of_wholesale) VALUES (?,?,?,?,?,?,?)");
    for (const r of matched) {
      const res = insM.run(r.date, r.commodity, num(r.price_inr_per_kg_retail), num(r.price_inr_per_kg_wholesale), r.state_name, num(r.retail_wholesale_gap_inr_per_kg), num(r.gap_percent_of_wholesale));
      if (Number(res.changes) === 0) ignored.matched++;
    }
    const counts = tableCounts(db);
    if (counts.retail !== expected.retail || counts.wholesale !== expected.wholesale || counts.matched !== expected.matched) {
      throw new Error(`Import validation failed. Expected ${JSON.stringify(expected)}, got ${JSON.stringify(counts)}`);
    }
    const setMeta = db.prepare("INSERT OR REPLACE INTO dataset_metadata (key,value) VALUES (?,?)");
    const meta: Record<string, string> = {
      seed_version: SEED_VERSION,
      seed_complete: "1",
      seeded_at: new Date().toISOString(),
      coverage: "Gujarat, India — State-level coverage",
      retail_unit: "INR/kg",
      wholesale_source_unit: "INR/quintal",
      wholesale_normalized_unit: "INR/kg (price / 100)",
      source: audit.scope.source,
      latest_data_note: audit.important_coverage_note,
      scope_note: audit.scope.note,
      requested_period: audit.scope.requested_period,
      audit_json: JSON.stringify(audit),
      source_files: JSON.stringify(Object.values(FILES)),
      imported_counts: JSON.stringify(counts),
      ignored_duplicate_keys: JSON.stringify(ignored),
    };
    for (const [k, v] of Object.entries(meta)) setMeta.run(k, v);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { db, report: { seeded: true, reason, counts: tableCounts(db), ignoredDuplicates: ignored } };
}

export { getMeta };
