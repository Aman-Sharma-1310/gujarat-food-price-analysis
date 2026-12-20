import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);

// backend/src/server.ts
import http from "node:http";
import fs2 from "node:fs";
import path2 from "node:path";

// backend/src/db.ts
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// backend/src/csv.ts
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
function parseCsvObjects(text) {
  const [header, ...rows] = parseCsv(text);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

// backend/src/db.ts
var APP_ROOT = process.env.APP_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
var DB_PATH = process.env.DB_PATH ?? path.join(APP_ROOT, "data", "gujarat_food_prices.db");
var RESOURCE_DIR = process.env.RESOURCE_DIR ?? path.join(APP_ROOT, "backend", "resources");
var FILES = {
  retail: "BharatPrice_Gujarat_Retail_2019-2024.csv",
  wholesale: "BharatPrice_Gujarat_Wholesale_2019-2024.csv",
  matched: "BharatPrice_Gujarat_Matched_Comparison_2019-2024.csv",
  audit: "BharatPrice_Data_Audit_2019-2024.json"
};
var SEED_VERSION = "1";
var SCHEMA = `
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
var num = (s) => {
  if (s === void 0 || s.trim() === "") return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
};
var bool = (s) => String(s).trim().toLowerCase() === "true" ? 1 : 0;
function readResource(name) {
  const p = path.join(RESOURCE_DIR, name);
  if (!fs.existsSync(p)) throw new Error(`Missing bundled data file: ${p}`);
  return fs.readFileSync(p, "utf8");
}
function tableCounts(db) {
  const c = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  return { retail: c("retail_prices"), wholesale: c("wholesale_prices"), matched: c("matched_comparison") };
}
function getMeta(db, key) {
  const r = db.prepare("SELECT value FROM dataset_metadata WHERE key = ?").get(key);
  return r?.value ?? null;
}
function initDatabase(dbPath = DB_PATH) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  const audit = JSON.parse(readResource(FILES.audit));
  const expected = { retail: audit.retail.rows, wholesale: audit.wholesale.rows, matched: audit.matched_comparison.rows };
  const have = tableCounts(db);
  const seededOk = getMeta(db, "seed_version") === SEED_VERSION && getMeta(db, "seed_complete") === "1" && have.retail === expected.retail && have.wholesale === expected.wholesale && have.matched === expected.matched;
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
    const insPrice = (table, unit) => db.prepare(`INSERT OR IGNORE INTO ${table} (id,date,state_name,state_code,commodity,price,price_unit,price_inr_per_kg,duplicate_date_commodity,market_type) VALUES (?,?,?,?,?,?,?,?,?,?)`);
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
    const meta = {
      seed_version: SEED_VERSION,
      seed_complete: "1",
      seeded_at: (/* @__PURE__ */ new Date()).toISOString(),
      coverage: "Gujarat, India \u2014 State-level coverage",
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
      ignored_duplicate_keys: JSON.stringify(ignored)
    };
    for (const [k, v] of Object.entries(meta)) setMeta.run(k, v);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { db, report: { seeded: true, reason, counts: tableCounts(db), ignoredDuplicates: ignored } };
}

// backend/src/validate.ts
var HttpError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function parseDate(v, name) {
  if (v === null || v === void 0 || v === "") return void 0;
  if (!DATE_RE.test(v)) throw new HttpError(400, `Invalid ${name}: expected YYYY-MM-DD.`);
  const d = /* @__PURE__ */ new Date(v + "T00:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new HttpError(400, `Invalid ${name}: ${v} is not a real calendar date.`);
  return v;
}
function parseRange(q) {
  const from = parseDate(q.get("from"), "from");
  const to = parseDate(q.get("to"), "to");
  if (from && to && from > to) throw new HttpError(400, "Invalid date range: 'from' must not be after 'to'.");
  return { from, to };
}
function parseMarket(q, def = "retail") {
  const m = q.get("market") ?? def;
  if (m !== "retail" && m !== "wholesale") throw new HttpError(400, "Invalid market: use 'retail' or 'wholesale'.");
  return m;
}
var CommodityRegistry = class {
  names;
  constructor(db) {
    const rows = db.prepare("SELECT commodity FROM retail_prices UNION SELECT commodity FROM wholesale_prices ORDER BY 1").all();
    this.names = new Set(rows.map((r) => r.commodity));
  }
  list() {
    return [...this.names];
  }
  require(name, field = "commodity") {
    if (!name) throw new HttpError(400, `Missing required parameter: ${field}.`);
    if (!this.names.has(name)) throw new HttpError(404, `Unknown commodity '${name}'. Use /api/commodities for valid names.`);
    return name;
  }
  /** Optional: undefined or 'all' => undefined. */
  optional(name) {
    if (!name || name === "all") return void 0;
    return this.require(name);
  }
  many(csv) {
    if (!csv || csv === "all") return this.list();
    const parts = csv.split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) throw new HttpError(400, "No commodities supplied.");
    if (parts.length > 40) throw new HttpError(400, "Too many commodities.");
    return [...new Set(parts.map((p) => this.require(p, "commodities")))];
  }
};

// backend/src/stats.ts
var sum = (a) => a.reduce((s, v) => s + v, 0);
var mean = (a) => a.length ? sum(a) / a.length : null;
function quantileSorted(s, p) {
  if (!s.length) return null;
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}
function variance(a, m = mean(a)) {
  if (a.length < 2 || m === null) return null;
  return a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1);
}
function describe(values) {
  const n = values.length;
  const empty = {
    count: 0,
    mean: null,
    median: null,
    mode: null,
    modeCount: null,
    modeMeaningful: false,
    min: null,
    max: null,
    range: null,
    variance: null,
    stdDev: null,
    q1: null,
    q3: null,
    iqr: null,
    cv: null,
    skewness: null,
    kurtosis: null
  };
  if (!n) return empty;
  const s = [...values].sort((x, y) => x - y);
  const m = sum(s) / n;
  const v = variance(s, m);
  const sd = v === null ? null : Math.sqrt(v);
  const q1 = quantileSorted(s, 0.25);
  const q3 = quantileSorted(s, 0.75);
  const freq = /* @__PURE__ */ new Map();
  for (const x of s) freq.set(x, (freq.get(x) ?? 0) + 1);
  let mode = null;
  let modeCount = 0;
  for (const [x, c] of freq) if (c > modeCount || c === modeCount && mode !== null && x < mode) {
    mode = x;
    modeCount = c;
  }
  const modeMeaningful = modeCount >= 3 && modeCount / n >= 0.02 && freq.size < n;
  let skew = null;
  let kurt = null;
  if (n >= 3) {
    const m2 = s.reduce((a, x) => a + (x - m) ** 2, 0) / n;
    const m3 = s.reduce((a, x) => a + (x - m) ** 3, 0) / n;
    const m4 = s.reduce((a, x) => a + (x - m) ** 4, 0) / n;
    if (m2 > 0) {
      skew = m3 / m2 ** 1.5;
      kurt = m4 / m2 ** 2 - 3;
    }
  }
  return {
    count: n,
    mean: m,
    median: quantileSorted(s, 0.5),
    mode,
    modeCount,
    modeMeaningful,
    min: s[0],
    max: s[n - 1],
    range: s[n - 1] - s[0],
    variance: v,
    stdDev: sd,
    q1,
    q3,
    iqr: q3 - q1,
    cv: sd !== null && m !== 0 ? sd / Math.abs(m) * 100 : null,
    skewness: skew,
    kurtosis: kurt
  };
}
function pearson(x, y) {
  const n = Math.min(x.length, y.length);
  if (n < 3) return { r: null, n };
  const mx = sum(x) / n, my = sum(y) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx, dy = y[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return { r: null, n };
  return { r: sxy / Math.sqrt(sxx * syy), n };
}
function iqrFences(values, k = 1.5) {
  const s = [...values].sort((a, b) => a - b);
  const q1 = quantileSorted(s, 0.25), q3 = quantileSorted(s, 0.75);
  if (q1 === null || q3 === null) return { q1, q3, iqr: null, lowerFence: null, upperFence: null, multiplier: k };
  const iqr = q3 - q1;
  return { q1, q3, iqr, lowerFence: q1 - k * iqr, upperFence: q3 + k * iqr, multiplier: k };
}
var VOLATILITY_THRESHOLDS = { lowBelow: 10, highAtOrAbove: 25 };
function volatilityLevel(cv) {
  if (cv === null) return null;
  if (cv < VOLATILITY_THRESHOLDS.lowBelow) return "Low";
  if (cv < VOLATILITY_THRESHOLDS.highAtOrAbove) return "Moderate";
  return "High";
}
var CORRELATION_METHOD = "Pearson product-moment correlation (linear)";
function correlationStrength(r) {
  if (r === null) return null;
  const a = Math.abs(r);
  return a >= 0.9 ? "very strong" : a >= 0.7 ? "strong" : a >= 0.4 ? "moderate" : a >= 0.2 ? "weak" : "very weak or no";
}
function correlationDirection(r) {
  if (r === null) return null;
  return r >= 0 ? "positive" : "negative";
}
function interpretCorrelation(r) {
  if (r === null) return "Not enough paired observations to compute a correlation.";
  return `There is a ${correlationStrength(r)} ${correlationDirection(r)} linear relationship (r = ${r.toFixed(3)}): ` + (r >= 0.7 ? "retail and wholesale prices tend to move together." : r <= -0.7 ? "prices tend to move in opposite directions." : "the two series only partly move together.") + " Correlation describes association only; it does not show that one price causes the other.";
}
function interpretSkewness(g) {
  if (g === null) return "Skewness unavailable.";
  if (Math.abs(g) < 0.5) return "Distribution is roughly symmetric.";
  return g > 0 ? "Right-skewed: a tail of occasional high prices pulls the mean above the median." : "Left-skewed: a tail of occasional low prices pulls the mean below the median.";
}
function interpretKurtosis(k) {
  if (k === null) return "Kurtosis unavailable.";
  if (Math.abs(k) < 0.5) return "Tail weight is close to a normal distribution.";
  return k > 0 ? "Heavy-tailed (excess kurtosis > 0): extreme prices are more common than in a normal distribution." : "Light-tailed (excess kurtosis < 0): prices are spread evenly with few extremes.";
}

// backend/src/queries.ts
var TABLE = { retail: "retail_prices", wholesale: "wholesale_prices" };
var MARKETS = ["retail", "wholesale"];
var MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function where(f, commodity, alias = "") {
  const a = alias ? alias + "." : "";
  const parts = [];
  const params = [];
  if (commodity) {
    parts.push(`${a}commodity = ?`);
    params.push(commodity);
  }
  if (f.from) {
    parts.push(`${a}date >= ?`);
    params.push(f.from);
  }
  if (f.to) {
    parts.push(`${a}date <= ?`);
    params.push(f.to);
  }
  return { sql: parts.length ? " AND " + parts.join(" AND ") : "", params };
}
var all = (db, sql, params = []) => db.prepare(sql).all(...params);
var one = (db, sql, params = []) => db.prepare(sql).get(...params);
function prices(db, m, f, commodity, column = "price_inr_per_kg") {
  const w = where(f, commodity);
  return all(db, `SELECT ${column} AS v FROM ${TABLE[m]} WHERE ${column} IS NOT NULL${w.sql}`, w.params).map((r) => r.v);
}
function pairs(db, f, commodity) {
  const w = where(f, commodity);
  return all(
    db,
    `SELECT date, commodity, price_inr_per_kg_retail AS r, price_inr_per_kg_wholesale AS w FROM matched_comparison
     WHERE price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL${w.sql}`,
    w.params
  );
}
function listCommodities(db) {
  const rows = all(db, `
    SELECT c.commodity,
      (SELECT COUNT(*) FROM retail_prices r WHERE r.commodity=c.commodity) AS retail_rows,
      (SELECT COUNT(r.price_inr_per_kg) FROM retail_prices r WHERE r.commodity=c.commodity) AS retail_valid,
      (SELECT AVG(r.price_inr_per_kg) FROM retail_prices r WHERE r.commodity=c.commodity) AS retail_avg,
      (SELECT MIN(r.date) FROM retail_prices r WHERE r.commodity=c.commodity) AS retail_from,
      (SELECT MAX(r.date) FROM retail_prices r WHERE r.commodity=c.commodity) AS retail_to,
      (SELECT COUNT(*) FROM wholesale_prices w WHERE w.commodity=c.commodity) AS wholesale_rows,
      (SELECT COUNT(w.price_inr_per_kg) FROM wholesale_prices w WHERE w.commodity=c.commodity) AS wholesale_valid,
      (SELECT AVG(w.price_inr_per_kg) FROM wholesale_prices w WHERE w.commodity=c.commodity) AS wholesale_avg_kg,
      (SELECT MIN(w.date) FROM wholesale_prices w WHERE w.commodity=c.commodity) AS wholesale_from,
      (SELECT MAX(w.date) FROM wholesale_prices w WHERE w.commodity=c.commodity) AS wholesale_to
    FROM (SELECT commodity FROM retail_prices UNION SELECT commodity FROM wholesale_prices) c ORDER BY c.commodity`);
  return rows.map((r) => ({
    name: r.commodity,
    retail: { rows: r.retail_rows, validPrices: r.retail_valid, avgInrPerKg: r.retail_avg, from: r.retail_from, to: r.retail_to },
    wholesale: { rows: r.wholesale_rows, validPrices: r.wholesale_valid, avgInrPerKg: r.wholesale_avg_kg, avgInrPerQuintal: r.wholesale_avg_kg === null ? null : r.wholesale_avg_kg * 100, from: r.wholesale_from, to: r.wholesale_to }
  }));
}
function missingMonths(db, m) {
  const have = new Set(all(db, `SELECT DISTINCT substr(date,1,7) ym FROM ${TABLE[m]}`).map((r) => r.ym));
  if (!have.size) return [];
  const sorted = [...have].sort();
  let [y, mo] = sorted[0].split("-").map(Number);
  const [ey, em] = sorted[sorted.length - 1].split("-").map(Number);
  const out = [];
  while (y < ey || y === ey && mo <= em) {
    const key = `${y}-${String(mo).padStart(2, "0")}`;
    if (!have.has(key)) out.push(key);
    if (++mo > 12) {
      mo = 1;
      y++;
    }
  }
  return out;
}
function overview(db) {
  const stat = (m) => one(db, `SELECT COUNT(*) rows, COUNT(price_inr_per_kg) valid,
      SUM(CASE WHEN price_inr_per_kg IS NULL THEN 1 ELSE 0 END) missing, SUM(duplicate_date_commodity) dups,
      MIN(date) dmin, MAX(date) dmax, AVG(price_inr_per_kg) avg_kg, COUNT(DISTINCT commodity) commodities,
      COUNT(DISTINCT substr(date,1,7)) months FROM ${TABLE[m]}`);
  const r = stat("retail"), w = stat("wholesale");
  const commodities = one(db, "SELECT COUNT(*) n FROM (SELECT commodity FROM retail_prices UNION SELECT commodity FROM wholesale_prices)").n;
  const ranked = listCommodities(db).filter((c) => c.retail.avgInrPerKg !== null).sort((a, b) => b.retail.avgInrPerKg - a.retail.avgInrPerKg);
  const pick = (c) => ({ name: c.name, retailAvgInrPerKg: c.retail.avgInrPerKg, wholesaleAvgInrPerKg: c.wholesale.avgInrPerKg });
  const yearly = (m) => all(db, `SELECT substr(date,1,4) y, COUNT(*) n FROM ${TABLE[m]} GROUP BY y ORDER BY y`);
  const matched = one(db, `SELECT COUNT(*) rows, SUM(CASE WHEN price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL THEN 1 ELSE 0 END) complete,
      SUM(CASE WHEN price_inr_per_kg_retail IS NULL THEN 1 ELSE 0 END) miss_r, SUM(CASE WHEN price_inr_per_kg_wholesale IS NULL THEN 1 ELSE 0 END) miss_w,
      MIN(date) dmin, MAX(date) dmax FROM matched_comparison`);
  const audit = JSON.parse(getMeta(db, "audit_json") ?? "{}");
  const gaps = { retail: missingMonths(db, "retail"), wholesale: missingMonths(db, "wholesale") };
  const validation = [
    { check: "Retail records", expected: audit.retail?.rows, actual: r.rows },
    { check: "Wholesale records", expected: audit.wholesale?.rows, actual: w.rows },
    { check: "Matched comparison records", expected: audit.matched_comparison?.rows, actual: matched.rows },
    { check: "Commodities", expected: 22, actual: commodities },
    { check: "Retail missing prices", expected: audit.retail?.missing_price, actual: r.missing },
    { check: "Wholesale missing prices", expected: audit.wholesale?.missing_price, actual: w.missing },
    { check: "Retail flagged duplicate date+commodity rows", expected: audit.retail?.duplicate_date_commodity_rows, actual: r.dups },
    { check: "Complete matched price pairs", expected: audit.matched_comparison?.complete_price_pairs, actual: matched.complete },
    { check: "Wholesale flagged duplicate date+commodity rows", expected: audit.wholesale?.duplicate_date_commodity_rows, actual: w.dups },
    { check: "Total observations (retail + wholesale)", expected: (audit.retail?.rows ?? 0) + (audit.wholesale?.rows ?? 0), actual: r.rows + w.rows }
  ].map((v) => ({ ...v, ok: v.expected === v.actual }));
  return {
    coverage: getMeta(db, "coverage"),
    latestDataNote: getMeta(db, "latest_data_note"),
    source: getMeta(db, "source"),
    units: { retail: "INR/kg", wholesaleOriginal: "INR/quintal", wholesaleNormalized: "INR/kg (INR/quintal \xF7 100)" },
    totals: { retailObservations: r.rows, wholesaleObservations: w.rows, totalObservations: r.rows + w.rows, commodities },
    dateRange: {
      from: [r.dmin, w.dmin].sort()[0],
      to: [r.dmax, w.dmax].sort().reverse()[0],
      retail: { from: r.dmin, to: r.dmax },
      wholesale: { from: w.dmin, to: w.dmax }
    },
    averages: {
      retailInrPerKg: r.avg_kg,
      wholesaleInrPerKg: w.avg_kg,
      wholesaleInrPerQuintal: w.avg_kg === null ? null : w.avg_kg * 100,
      note: "Unweighted mean of all valid observations across the 22 commodities (a simple benchmark, not a price index)."
    },
    highestAverage: ranked.slice(0, 5).map(pick),
    lowestAverage: ranked.slice(-5).reverse().map(pick),
    trend: trends(db, { f: {}, granularity: "monthly" }).points,
    dataQuality: {
      retail: { rows: r.rows, validPrices: r.valid, missingPrices: r.missing, flaggedDuplicateRows: r.dups, monthsWithData: r.months },
      wholesale: { rows: w.rows, validPrices: w.valid, missingPrices: w.missing, flaggedDuplicateRows: w.dups, monthsWithData: w.months },
      matched: { rows: matched.rows, completePairs: matched.complete, missingRetailInPairs: matched.miss_r, missingWholesaleInPairs: matched.miss_w, note: "Derived comparison table; its rows are not additional observations." },
      yearlyRecords: { retail: yearly("retail"), wholesale: yearly("wholesale") },
      validation,
      monthsWithoutRecords: gaps,
      notes: [
        "Missing prices are stored as NULL and excluded from calculations; they are never treated as zero.",
        "Retail duplicate date+commodity rows are retained and flagged, not discarded; they are included in statistics for transparency.",
        gaps.wholesale.length ? `The wholesale source has no records for ${gaps.wholesale.join(", ")}; wholesale lines show a gap there and 2023 wholesale averages rest on thinner coverage. Nothing was filled in or estimated.` : "",
        gaps.retail.length ? `The retail source has no records for ${gaps.retail.join(", ")}.` : "",
        audit.important_coverage_note ?? ""
      ].filter(Boolean)
    }
  };
}
var GRANULARITIES = ["daily", "monthly", "quarterly", "yearly", "seasonal"];
var PERIOD_SQL = {
  daily: "date",
  monthly: "substr(date,1,7)",
  quarterly: "substr(date,1,4) || '-Q' || ((CAST(substr(date,6,2) AS INTEGER)+2)/3)",
  yearly: "substr(date,1,4)",
  seasonal: "substr(date,6,2)"
};
var SEASON_SQL = `CASE WHEN CAST(substr(date,6,2) AS INTEGER) IN (12,1,2) THEN 'Winter (Dec\u2013Feb)'
  WHEN CAST(substr(date,6,2) AS INTEGER) IN (3,4,5) THEN 'Summer (Mar\u2013May)'
  WHEN CAST(substr(date,6,2) AS INTEGER) IN (6,7,8,9) THEN 'Monsoon (Jun\u2013Sep)' ELSE 'Post-monsoon (Oct\u2013Nov)' END`;
function groupAvg(db, m, expr, f, commodity) {
  const w = where(f, commodity);
  return all(
    db,
    `SELECT ${expr} AS period, AVG(price_inr_per_kg) avg, COUNT(price_inr_per_kg) n, MIN(price_inr_per_kg) mn, MAX(price_inr_per_kg) mx
     FROM ${TABLE[m]} WHERE price_inr_per_kg IS NOT NULL${w.sql} GROUP BY period ORDER BY period`,
    w.params
  );
}
function trends(db, p) {
  const expr = PERIOD_SQL[p.granularity];
  const rr = groupAvg(db, "retail", expr, p.f, p.commodity);
  const ww = groupAvg(db, "wholesale", expr, p.f, p.commodity);
  const map = /* @__PURE__ */ new Map();
  const ensure = (period) => {
    let t = map.get(period);
    if (!t) {
      t = { period, label: p.granularity === "seasonal" ? MONTH_NAMES[Number(period) - 1] : period, retail: null, wholesale: null, retailCount: 0, wholesaleCount: 0, gap: null, gapPct: null, retailMin: null, retailMax: null, wholesaleMin: null, wholesaleMax: null };
      map.set(period, t);
    }
    return t;
  };
  for (const r of rr) {
    const t = ensure(r.period);
    t.retail = r.avg;
    t.retailCount = r.n;
    t.retailMin = r.mn;
    t.retailMax = r.mx;
  }
  for (const r of ww) {
    const t = ensure(r.period);
    t.wholesale = r.avg;
    t.wholesaleCount = r.n;
    t.wholesaleMin = r.mn;
    t.wholesaleMax = r.mx;
  }
  const points = [...map.values()].sort((a, b) => a.period.localeCompare(b.period));
  for (const t of points) if (t.retail !== null && t.wholesale !== null) {
    t.gap = t.retail - t.wholesale;
    t.gapPct = t.gap / t.wholesale * 100;
  }
  const out = {
    commodity: p.commodity ?? "All commodities (unweighted average)",
    granularity: p.granularity,
    filters: p.f,
    units: "INR/kg (wholesale converted from INR/quintal \xF7 100)",
    points
  };
  if (p.granularity === "seasonal") {
    const ra = mean(prices(db, "retail", p.f, p.commodity)), wa = mean(prices(db, "wholesale", p.f, p.commodity));
    for (const t of points) {
      t.retailIndex = t.retail !== null && ra ? t.retail / ra * 100 : null;
      t.wholesaleIndex = t.wholesale !== null && wa ? t.wholesale / wa * 100 : null;
    }
    const sr = groupAvg(db, "retail", SEASON_SQL, p.f, p.commodity), sw = groupAvg(db, "wholesale", SEASON_SQL, p.f, p.commodity);
    const names = ["Winter (Dec\u2013Feb)", "Summer (Mar\u2013May)", "Monsoon (Jun\u2013Sep)", "Post-monsoon (Oct\u2013Nov)"];
    out.seasons = names.map((name) => {
      const a = sr.find((x) => x.period === name), b = sw.find((x) => x.period === name);
      return {
        season: name,
        retail: a?.avg ?? null,
        wholesale: b?.avg ?? null,
        retailCount: a?.n ?? 0,
        wholesaleCount: b?.n ?? 0,
        retailIndex: a && ra ? a.avg / ra * 100 : null,
        wholesaleIndex: b && wa ? b.avg / wa * 100 : null
      };
    });
    out.indexNote = "Index = average for the month/season \xF7 overall average for the selected filter \xD7 100.";
    const ri = points.filter((t) => t.retailIndex != null);
    if (ri.length) {
      const hi = ri.reduce((a, b) => b.retailIndex > a.retailIndex ? b : a), lo = ri.reduce((a, b) => b.retailIndex < a.retailIndex ? b : a);
      out.summary = `Retail prices are typically highest in ${hi.label} (index ${hi.retailIndex.toFixed(1)}) and lowest in ${lo.label} (index ${lo.retailIndex.toFixed(1)}). Note: seasonal averages also reflect the long-run price trend across years.`;
    }
  }
  return out;
}
function gapStats(db, f, commodity) {
  const pr = pairs(db, f, commodity);
  const gaps = pr.map((x) => x.r - x.w);
  const pcts = pr.map((x) => (x.r - x.w) / x.w * 100);
  const c = pearson(pr.map((x) => x.r), pr.map((x) => x.w));
  return {
    pairedCount: pr.length,
    meanGapInrPerKg: mean(gaps),
    meanGapPercentOfWholesale: mean(pcts),
    medianGapInrPerKg: describe(gaps).median,
    retailHigherShare: pr.length ? gaps.filter((g) => g > 0).length / pr.length : null,
    correlation: { r: c.r, n: c.n, method: CORRELATION_METHOD, strength: correlationStrength(c.r), direction: correlationDirection(c.r), interpretation: interpretCorrelation(c.r) }
  };
}
function commodityAnalysis(db, commodity, f) {
  const retail = describe(prices(db, "retail", f, commodity));
  const wholesale = describe(prices(db, "wholesale", f, commodity));
  const wholesaleOriginal = describe(prices(db, "wholesale", f, commodity, "price"));
  const gap = gapStats(db, f, commodity);
  const span = (m) => {
    const w = where(f, commodity);
    return one(db, `SELECT MIN(date) a, MAX(date) b, COUNT(*) rows, SUM(CASE WHEN price_inr_per_kg IS NULL THEN 1 ELSE 0 END) missing, SUM(duplicate_date_commodity) dups FROM ${TABLE[m]} WHERE 1=1${w.sql}`, w.params);
  };
  const rs = span("retail"), ws = span("wholesale");
  const meanDiff = retail.mean !== null && wholesale.mean !== null ? retail.mean - wholesale.mean : null;
  return {
    commodity,
    filters: f,
    units: { retail: "INR/kg", wholesaleNormalized: "INR/kg (\xF7100)", wholesaleOriginal: "INR/quintal" },
    coverage: { retail: { from: rs.a, to: rs.b, rows: rs.rows, missing: rs.missing ?? 0, flaggedDuplicates: rs.dups ?? 0 }, wholesale: { from: ws.a, to: ws.b, rows: ws.rows, missing: ws.missing ?? 0, flaggedDuplicates: ws.dups ?? 0 } },
    retail,
    wholesale,
    wholesaleOriginal,
    difference: {
      meanRetailMinusMeanWholesaleInrPerKg: meanDiff,
      meanDifferencePercentOfWholesale: meanDiff !== null && wholesale.mean ? meanDiff / wholesale.mean * 100 : null,
      paired: gap,
      note: "Mean difference uses all valid observations in range; 'paired' uses only dates where both retail and wholesale prices exist."
    },
    volatility: { cv: retail.cv, level: volatilityLevel(retail.cv), wholesaleCv: wholesale.cv, wholesaleLevel: volatilityLevel(wholesale.cv) }
  };
}
function groupBy(rows, key) {
  const m = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const k = key(r);
    (m.get(k) ?? m.set(k, []).get(k)).push(r);
  }
  return m;
}
function rowsFor(db, m, f, commodity) {
  const w = where(f, commodity);
  return all(db, `SELECT date, commodity, price_inr_per_kg AS v FROM ${TABLE[m]} WHERE price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`, w.params);
}
function periodTable(db, f, commodity, keyFn) {
  const rt = groupBy(rowsFor(db, "retail", f, commodity), (r) => keyFn(r.date));
  const wt = groupBy(rowsFor(db, "wholesale", f, commodity), (r) => keyFn(r.date));
  const keys = [.../* @__PURE__ */ new Set([...rt.keys(), ...wt.keys()])].sort();
  return keys.map((k) => {
    const a = describe((rt.get(k) ?? []).map((x) => x.v)), b = describe((wt.get(k) ?? []).map((x) => x.v));
    const g = a.mean !== null && b.mean !== null ? a.mean - b.mean : null;
    return {
      period: k,
      retail: { n: a.count, mean: a.mean, median: a.median, stdDev: a.stdDev, cv: a.cv, min: a.min, max: a.max },
      wholesale: { n: b.count, mean: b.mean, median: b.median, stdDev: b.stdDev, cv: b.cv, min: b.min, max: b.max },
      gap: g,
      gapPct: g !== null && b.mean ? g / b.mean * 100 : null
    };
  });
}
function statistics(db, commodity, f) {
  const base = commodityAnalysis(db, commodity, f);
  const yearly = periodTable(db, f, commodity, (d2) => d2.slice(0, 4));
  yearly.forEach((y, i) => {
    const prev = yearly[i - 1];
    y.retailYoYPct = prev?.retail.mean && y.retail.mean !== null ? (y.retail.mean - prev.retail.mean) / prev.retail.mean * 100 : null;
    y.wholesaleYoYPct = prev?.wholesale.mean && y.wholesale.mean !== null ? (y.wholesale.mean - prev.wholesale.mean) / prev.wholesale.mean * 100 : null;
  });
  const monthOfYear = periodTable(db, f, commodity, (d2) => d2.slice(5, 7)).map((m) => ({ ...m, label: MONTH_NAMES[Number(m.period) - 1] }));
  const r = base.retail, w = base.wholesale;
  const interpretations = [];
  if (r.count) {
    interpretations.push(`Retail ${commodity}: mean \u20B9${r.mean.toFixed(2)}/kg, median \u20B9${r.median.toFixed(2)}/kg, from \u20B9${r.min.toFixed(2)} to \u20B9${r.max.toFixed(2)} (range \u20B9${r.range.toFixed(2)}).`);
    interpretations.push(`Coefficient of variation ${r.cv.toFixed(1)}% \u2192 ${base.volatility.level} volatility (Low < ${VOLATILITY_THRESHOLDS.lowBelow}%, Moderate ${VOLATILITY_THRESHOLDS.lowBelow}\u2013${VOLATILITY_THRESHOLDS.highAtOrAbove}%, High \u2265 ${VOLATILITY_THRESHOLDS.highAtOrAbove}%). Because prices trend over 2019\u20132024, part of this reflects long-run change, not only short-term swings.`);
    interpretations.push(interpretSkewness(r.skewness));
    interpretations.push(interpretKurtosis(r.kurtosis));
    interpretations.push(`Middle 50% of retail prices lie between \u20B9${r.q1.toFixed(2)} and \u20B9${r.q3.toFixed(2)} (IQR \u20B9${r.iqr.toFixed(2)}).`);
    if (r.mean !== null && r.median !== null && Math.abs(r.mean - r.median) / r.mean > 0.03) interpretations.push(`Mean and median differ by ${(Math.abs(r.mean - r.median) / r.mean * 100).toFixed(1)}%, indicating the mean is influenced by high or low extremes.`);
    interpretations.push(r.modeMeaningful ? `Most frequent retail price: \u20B9${r.mode.toFixed(2)}/kg (${r.modeCount} observations).` : "Mode is not meaningful here: no single price repeats often enough to represent the series.");
  } else interpretations.push("No retail observations with a valid price in this range.");
  if (w.count) {
    interpretations.push(`Wholesale (converted): mean \u20B9${w.mean.toFixed(2)}/kg (\u20B9${(w.mean * 100).toFixed(0)}/quintal), CV ${w.cv.toFixed(1)}% \u2192 ${base.volatility.wholesaleLevel} volatility.`);
  }
  const d = base.difference;
  if (d.paired.pairedCount) {
    interpretations.push(`On ${d.paired.pairedCount} matched dates, retail exceeded wholesale by \u20B9${d.paired.meanGapInrPerKg.toFixed(2)}/kg on average (${d.paired.meanGapPercentOfWholesale.toFixed(1)}% of the wholesale price).`);
    interpretations.push(d.paired.correlation.interpretation);
  } else interpretations.push("No matched retail\u2013wholesale pairs in this range, so correlation cannot be computed.");
  return { ...base, yearly, monthOfYear, interpretations };
}
function allCorrelations(db, f) {
  const g = groupBy(pairs(db, f), (r) => r.commodity);
  const rows = [...g.entries()].map(([commodity, pr]) => {
    const c = pearson(pr.map((x) => x.r), pr.map((x) => x.w));
    return { commodity, r: c.r, n: c.n, method: CORRELATION_METHOD, strength: correlationStrength(c.r), direction: correlationDirection(c.r), interpretation: interpretCorrelation(c.r) };
  }).sort((a, b) => (b.r ?? -2) - (a.r ?? -2));
  return { filters: f, method: CORRELATION_METHOD, description: "Pearson correlation between retail and wholesale INR/kg on dates where both prices exist (matched_comparison, complete pairs only). n = number of matched observations.", rows };
}
function volatilityRanking(db, f, market) {
  const grouped = { retail: /* @__PURE__ */ new Map(), wholesale: /* @__PURE__ */ new Map() };
  for (const m of MARKETS) for (const [k, v] of groupBy(rowsFor(db, m, f), (r) => r.commodity)) grouped[m].set(k, v.map((x) => x.v));
  const names = [.../* @__PURE__ */ new Set([...grouped.retail.keys(), ...grouped.wholesale.keys()])];
  const rows = names.map((name) => {
    const rd = describe(grouped.retail.get(name) ?? []), wd = describe(grouped.wholesale.get(name) ?? []);
    const sel = market === "retail" ? rd : wd;
    return {
      commodity: name,
      cv: sel.cv,
      level: volatilityLevel(sel.cv),
      mean: sel.mean,
      stdDev: sel.stdDev,
      observations: sel.count,
      retailCv: rd.cv,
      retailLevel: volatilityLevel(rd.cv),
      wholesaleCv: wd.cv,
      wholesaleLevel: volatilityLevel(wd.cv)
    };
  }).filter((r) => r.cv !== null).sort((a, b) => b.cv - a.cv).map((r, i) => ({ rank: i + 1, ...r }));
  const counts = { Low: 0, Moderate: 0, High: 0 };
  rows.forEach((r) => counts[r.level]++);
  return {
    market,
    filters: f,
    metric: "Coefficient of variation (CV% = standard deviation \xF7 mean \xD7 100)",
    thresholds: [
      { level: "Low", rule: `CV < ${VOLATILITY_THRESHOLDS.lowBelow}%` },
      { level: "Moderate", rule: `${VOLATILITY_THRESHOLDS.lowBelow}% \u2264 CV < ${VOLATILITY_THRESHOLDS.highAtOrAbove}%` },
      { level: "High", rule: `CV \u2265 ${VOLATILITY_THRESHOLDS.highAtOrAbove}%` }
    ],
    counts,
    rows,
    interpretation: rows.length ? `${rows[0].commodity} is the most volatile (CV ${rows[0].cv.toFixed(1)}%) and ${rows[rows.length - 1].commodity} the least (CV ${rows[rows.length - 1].cv.toFixed(1)}%). CV is computed on raw prices over the selected period, so it includes long-run price changes as well as short-term swings.` : "No data in this range."
  };
}
function outliers(db, f, market, k, commodity) {
  const rows = rowsFor(db, market, f, commodity);
  const g = groupBy(rows, (r) => r.commodity);
  const summary = [...g.entries()].map(([name, rs]) => {
    const fe = iqrFences(rs.map((x) => x.v), k);
    const out = rs.filter((x) => x.v < fe.lowerFence || x.v > fe.upperFence);
    return {
      commodity: name,
      observations: rs.length,
      ...fe,
      outlierCount: out.length,
      outlierPercent: out.length / rs.length * 100,
      low: out.filter((x) => x.v < fe.lowerFence).length,
      high: out.filter((x) => x.v > fe.upperFence).length,
      _out: out,
      _fe: fe
    };
  }).sort((a, b) => b.outlierCount - a.outlierCount);
  const LIMIT = 500;
  const list = commodity && summary[0] ? summary[0]._out.map((x) => ({ date: x.date, price: x.v, direction: x.v > summary[0]._fe.upperFence ? "high" : "low" })) : null;
  return {
    market,
    filters: f,
    commodity: commodity ?? null,
    method: `IQR rule: values below Q1 \u2212 ${k}\xD7IQR or above Q3 + ${k}\xD7IQR are flagged.`,
    multiplier: k,
    summary: summary.map(({ _out, _fe, ...rest }) => rest),
    outliers: list ? list.slice(0, LIMIT) : null,
    outlierListTruncated: list ? list.length > LIMIT : false,
    interpretation: commodity ? summary[0] ? `${summary[0].outlierCount} of ${summary[0].observations} ${market} observations (${summary[0].outlierPercent.toFixed(2)}%) fall outside the IQR fences. Flagged values are statistical outliers, not necessarily errors \u2014 they can reflect genuine price spikes (e.g. seasonal vegetable prices or long-run inflation).` : "No observations in this range." : "Select a commodity to list individual flagged observations."
  };
}
function fullDatasetQuality(db) {
  const q = (sql) => one(db, sql).n ?? 0;
  const retail = q("SELECT COUNT(*) n FROM retail_prices"), wholesale = q("SELECT COUNT(*) n FROM wholesale_prices");
  return {
    scope: "Gujarat state-level data (no district-level observations); historical, Jan 2019 \u2013 Aug 2024; not live.",
    retailObservations: retail,
    wholesaleObservations: wholesale,
    totalObservations: retail + wholesale,
    missingRetailPrices: q("SELECT COUNT(*) n FROM retail_prices WHERE price_inr_per_kg IS NULL"),
    missingWholesalePrices: q("SELECT COUNT(*) n FROM wholesale_prices WHERE price_inr_per_kg IS NULL"),
    flaggedRetailDuplicateRows: q("SELECT COALESCE(SUM(duplicate_date_commodity),0) n FROM retail_prices"),
    flaggedWholesaleDuplicateRows: q("SELECT COALESCE(SUM(duplicate_date_commodity),0) n FROM wholesale_prices"),
    matchedComparisonRows: q("SELECT COUNT(*) n FROM matched_comparison"),
    note: "Matched comparison rows are a derived pairing table and are not added to the total observation count."
  };
}
function report(db, commodities, f) {
  const summaries = commodities.map((c) => {
    const a = commodityAnalysis(db, c, f);
    const ro = outliers(db, f, "retail", 1.5, c).summary[0];
    const wo = outliers(db, f, "wholesale", 1.5, c).summary[0];
    const mt = trends(db, { commodity: c, f, granularity: "monthly" }).points;
    const rm = mt.filter((p) => p.retail !== null);
    const first = rm[0], last = rm[rm.length - 1];
    return {
      commodity: c,
      retail: a.retail,
      wholesale: a.wholesale,
      wholesaleOriginal: a.wholesaleOriginal,
      difference: a.difference,
      volatility: a.volatility,
      retailOutliers: ro?.outlierCount ?? 0,
      wholesaleOutliers: wo?.outlierCount ?? 0,
      coverage: a.coverage,
      change: first && last && first.period !== last.period ? { fromMonth: first.period, toMonth: last.period, fromRetail: first.retail, toRetail: last.retail, pct: (last.retail - first.retail) / first.retail * 100 } : null
    };
  });
  const valid = summaries.filter((s) => s.retail.mean !== null);
  const findings = [];
  const meta = { coverage: getMeta(db, "coverage") ?? "", latest: getMeta(db, "latest_data_note") ?? "" };
  findings.push(`Coverage: ${meta.coverage}. Data are historical, ending in August 2024; no live or later data is included.`);
  if (valid.length) {
    const byMean = [...valid].sort((a, b) => b.retail.mean - a.retail.mean);
    findings.push(`Highest average retail price: ${byMean[0].commodity} (\u20B9${byMean[0].retail.mean.toFixed(2)}/kg). Lowest: ${byMean[byMean.length - 1].commodity} (\u20B9${byMean[byMean.length - 1].retail.mean.toFixed(2)}/kg).`);
    const byCv = [...valid].filter((s) => s.retail.cv !== null).sort((a, b) => b.retail.cv - a.retail.cv);
    if (byCv.length) {
      findings.push(`Most volatile retail price: ${byCv[0].commodity} (CV ${byCv[0].retail.cv.toFixed(1)}%, ${byCv[0].volatility.level}). Most stable: ${byCv[byCv.length - 1].commodity} (CV ${byCv[byCv.length - 1].retail.cv.toFixed(1)}%, ${byCv[byCv.length - 1].volatility.level}).`);
      const lv = { Low: 0, Moderate: 0, High: 0 };
      byCv.forEach((s) => lv[s.volatility.level]++);
      findings.push(`Volatility mix (CV thresholds Low < 10%, Moderate 10\u201325%, High \u2265 25%): ${lv.Low} low, ${lv.Moderate} moderate, ${lv.High} high.`);
    }
    const ch = valid.filter((s) => s.change).sort((a, b) => b.change.pct - a.change.pct);
    if (ch.length) findings.push(`Largest retail change between first and last month in range: ${ch[0].commodity} (${ch[0].change.pct >= 0 ? "+" : ""}${ch[0].change.pct.toFixed(1)}%, ${ch[0].change.fromMonth} \u2192 ${ch[0].change.toMonth}). Smallest: ${ch[ch.length - 1].commodity} (${ch[ch.length - 1].change.pct >= 0 ? "+" : ""}${ch[ch.length - 1].change.pct.toFixed(1)}%).`);
    const gp = valid.filter((s) => s.difference.paired.meanGapPercentOfWholesale !== null).sort((a, b) => b.difference.paired.meanGapPercentOfWholesale - a.difference.paired.meanGapPercentOfWholesale);
    if (gp.length) findings.push(`Widest average retail\u2013wholesale margin: ${gp[0].commodity} (${gp[0].difference.paired.meanGapPercentOfWholesale.toFixed(1)}% of wholesale). Narrowest: ${gp[gp.length - 1].commodity} (${gp[gp.length - 1].difference.paired.meanGapPercentOfWholesale.toFixed(1)}%).`);
    const mo = [...valid].sort((a, b) => b.retailOutliers - a.retailOutliers)[0];
    if (mo.retailOutliers > 0) findings.push(`Most IQR outliers in retail prices: ${mo.commodity} (${mo.retailOutliers} observations).`);
  } else findings.push("No retail observations with valid prices match the selected filters.");
  const miss = summaries.reduce((a, s) => a + s.coverage.retail.missing + s.coverage.wholesale.missing, 0);
  const dup = summaries.reduce((a, s) => a + s.coverage.retail.flaggedDuplicates, 0);
  findings.push(`Data quality in this selection: ${miss} records have a missing price (excluded from statistics, not treated as zero); ${dup} retail rows are flagged duplicate date+commodity and are retained.`);
  const monthly = commodities.flatMap((c) => trends(db, { commodity: c, f, granularity: "monthly" }).points.map((p) => ({
    commodity: c,
    month: p.period,
    retailInrPerKg: p.retail,
    wholesaleInrPerKg: p.wholesale,
    wholesaleInrPerQuintal: p.wholesale === null ? null : p.wholesale * 100,
    gapInrPerKg: p.gap,
    retailObservations: p.retailCount,
    wholesaleObservations: p.wholesaleCount
  })));
  return {
    title: "Gujarat Food Price Analysis \u2014 Report",
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    coverage: meta.coverage,
    dataNote: meta.latest,
    source: getMeta(db, "source"),
    units: { retail: "INR/kg", wholesaleOriginal: "INR/quintal", wholesaleNormalized: "INR/kg (INR/quintal \xF7 100)" },
    filters: { commodities, from: f.from ?? null, to: f.to ?? null },
    findings,
    summaries,
    monthly,
    dataQuality: fullDatasetQuality(db)
  };
}
function recordRows(db, commodities, f) {
  const out = [];
  for (const m of MARKETS) {
    const ph = commodities.map(() => "?").join(",");
    const w = where(f);
    const rows = all(db, `SELECT date, state_name, commodity, price, price_unit, price_inr_per_kg, duplicate_date_commodity FROM ${TABLE[m]} WHERE commodity IN (${ph})${w.sql} ORDER BY date, commodity`, [...commodities, ...w.params]);
    for (const r of rows) out.push({ market: m, date: r.date, state: r.state_name, commodity: r.commodity, original_price: r.price, original_unit: r.price_unit, price_inr_per_kg: r.price_inr_per_kg, duplicate_date_commodity_flag: r.duplicate_date_commodity ? "true" : "false" });
  }
  return out.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.commodity).localeCompare(String(b.commodity)) || String(a.market).localeCompare(String(b.market)));
}
function toCsv(rows, columns) {
  const cols = columns ?? (rows[0] ? Object.keys(rows[0]) : []);
  const esc = (v) => {
    if (v === null || v === void 0) return "";
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}
function summaryRows(rep) {
  return rep.summaries.map((s) => ({
    commodity: s.commodity,
    retail_observations: s.retail.count,
    retail_mean_inr_per_kg: s.retail.mean,
    retail_median: s.retail.median,
    retail_min: s.retail.min,
    retail_max: s.retail.max,
    retail_std_dev: s.retail.stdDev,
    retail_variance: s.retail.variance,
    retail_cv_percent: s.retail.cv,
    retail_q1: s.retail.q1,
    retail_q3: s.retail.q3,
    retail_iqr: s.retail.iqr,
    retail_skewness: s.retail.skewness,
    retail_kurtosis: s.retail.kurtosis,
    wholesale_observations: s.wholesale.count,
    wholesale_mean_inr_per_kg: s.wholesale.mean,
    wholesale_mean_inr_per_quintal: s.wholesaleOriginal.mean,
    wholesale_median_inr_per_kg: s.wholesale.median,
    wholesale_min_inr_per_kg: s.wholesale.min,
    wholesale_max_inr_per_kg: s.wholesale.max,
    wholesale_std_dev_inr_per_kg: s.wholesale.stdDev,
    wholesale_cv_percent: s.wholesale.cv,
    mean_retail_minus_wholesale_inr_per_kg: s.difference.meanRetailMinusMeanWholesaleInrPerKg,
    paired_mean_gap_percent_of_wholesale: s.difference.paired.meanGapPercentOfWholesale,
    retail_wholesale_pearson_r: s.difference.paired.correlation.r,
    volatility_level: s.volatility.level,
    retail_iqr_outliers: s.retailOutliers,
    wholesale_iqr_outliers: s.wholesaleOutliers
  }));
}

// backend/src/charts.ts
var MARKETS2 = ["retail", "wholesale"];
function pctChange(cur, prev) {
  if (cur === null || cur === void 0 || prev === null || prev === void 0) return null;
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  return (cur - prev) / Math.abs(prev) * 100;
}
function rangeLabel(months) {
  if (months.length === 12) return "Jan\u2013Dec";
  if (!months.length) return "no months";
  if (months.length === 1) return MONTH_NAMES[months[0] - 1];
  const m = [...months].sort((a, b) => a - b);
  const contiguous = m[m.length - 1] - m[0] + 1 === m.length;
  return contiguous ? `${MONTH_NAMES[m[0] - 1]}\u2013${MONTH_NAMES[m[m.length - 1] - 1]}` : `${m.length} of 12 months (${m.map((x) => MONTH_NAMES[x - 1]).join(", ")})`;
}
var SCATTER_RULE = "A least-squares line is drawn only when n \u2265 30, wholesale prices vary, and |r| \u2265 0.5.";
function scatter(db, commodity, f) {
  const w = where(f, commodity);
  const rows = all(
    db,
    `SELECT date, price_inr_per_kg_retail r, price_inr_per_kg_wholesale w FROM matched_comparison
     WHERE price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL${w.sql} ORDER BY date`,
    w.params
  );
  const valid = (m) => one(db, `SELECT COUNT(price_inr_per_kg) n FROM ${TABLE[m]} WHERE 1=1${w.sql}`, w.params).n;
  const n = rows.length;
  const xs = rows.map((x) => x.w), ys = rows.map((x) => x.r);
  const c = pearson(xs, ys);
  const mx = mean(xs), my = mean(ys);
  let sxx = 0, sxy = 0;
  if (mx !== null && my !== null) for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
  }
  let regression = { shown: false, rule: SCATTER_RULE, reason: "", intercept: null, slope: null, rSquared: null };
  if (n < 30) regression.reason = `Only ${n} matched observations (fewer than 30): a fitted line would be unreliable.`;
  else if (sxx === 0) regression.reason = "Wholesale prices do not vary in this selection, so no slope can be estimated.";
  else if (c.r === null || Math.abs(c.r) < 0.5) regression.reason = `|r| = ${c.r === null ? "n/a" : Math.abs(c.r).toFixed(3)} is below 0.5: the relationship is not linear enough for a line to describe it.`;
  else {
    const slope = sxy / sxx;
    regression = { shown: true, rule: SCATTER_RULE, reason: "", slope, intercept: my - slope * mx, rSquared: c.r * c.r };
  }
  return {
    commodity,
    filters: f,
    observationUnit: "One point = one matched date for one commodity in Gujarat (state level).",
    matching: "Exact date + Gujarat + commodity, from the matched comparison table. Only dates with a valid retail AND a valid wholesale price are plotted; unmatched observations are not paired. Duplicate date/commodity keys are excluded by the source pairing.",
    axes: { x: "Wholesale price, INR/kg (original INR/quintal \xF7 100)", y: "Retail price, INR/kg" },
    n,
    dateRange: { from: rows[0]?.date ?? null, to: rows[n - 1]?.date ?? null },
    correlation: { r: c.r, n: c.n, method: "Pearson product-moment correlation (linear)" },
    regression,
    equalPriceShare: n ? rows.filter((x) => x.r > x.w).length / n : null,
    disclosure: { retailValid: valid("retail"), wholesaleValid: valid("wholesale"), matched: n, retailNotPlotted: valid("retail") - n, wholesaleNotPlotted: valid("wholesale") - n },
    points: rows.map((x) => [x.date, x.r, x.w])
  };
}
function boxStats(values, k = 1.5) {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return { n: 0, min: null, q1: null, median: null, q3: null, max: null, iqr: null, lowerFence: null, upperFence: null, whiskerLow: null, whiskerHigh: null, outlierCount: 0, outliers: [] };
  const q1 = quantileSorted(s, 0.25), q3 = quantileSorted(s, 0.75), iqr = q3 - q1;
  const lowerFence = q1 - k * iqr, upperFence = q3 + k * iqr;
  const inside = s.filter((v) => v >= lowerFence && v <= upperFence);
  const out = s.filter((v) => v < lowerFence || v > upperFence);
  const counts = /* @__PURE__ */ new Map();
  for (const v of out) counts.set(v, (counts.get(v) ?? 0) + 1);
  return {
    n,
    min: s[0],
    q1,
    median: quantileSorted(s, 0.5),
    q3,
    max: s[n - 1],
    iqr,
    lowerFence,
    upperFence,
    whiskerLow: inside[0],
    whiskerHigh: inside[inside.length - 1],
    outlierCount: out.length,
    outliers: [...counts.entries()].map(([value, count]) => ({ value, count }))
  };
}
function boxplot(db, commodity, f, group, market) {
  const w = where(f, commodity);
  const fetch = (m) => all(db, `SELECT date, price_inr_per_kg v FROM ${TABLE[m]} WHERE price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`, w.params);
  const span = (rows) => ({ from: rows[0]?.date ?? null, to: rows[rows.length - 1]?.date ?? null });
  let groups = [];
  if (group === "market") {
    groups = MARKETS2.map((m) => {
      const rows = fetch(m);
      return { key: m, label: m === "retail" ? "Retail (INR/kg)" : "Wholesale (INR/kg)", dateRange: span(rows), ...boxStats(rows.map((r) => r.v)) };
    });
  } else {
    const rows = fetch(market);
    const by = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const y = r.date.slice(0, 4);
      (by.get(y) ?? by.set(y, []).get(y)).push(r);
    }
    groups = [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([y, rs]) => {
      const months = [...new Set(rs.map((r) => Number(r.date.slice(5, 7))))];
      return { key: y, label: y, partial: months.length < 12, coverage: rangeLabel(months), dateRange: span(rs), ...boxStats(rs.map((r) => r.v)) };
    });
  }
  return {
    commodity,
    group,
    market: group === "year" ? market : null,
    filters: f,
    multiplier: 1.5,
    units: "INR/kg (wholesale converted from INR/quintal \xF7 100)",
    quantileMethod: "Linear interpolation between order statistics (same as the Statistical Analysis tables).",
    whiskerRule: "Whiskers reach the most extreme observation within 1.5 \xD7 IQR of the box; points beyond are outliers.",
    groups
  };
}
function seasonalByYear(db, commodity, f, market) {
  const w = where(f, commodity);
  const rows = all(
    db,
    `SELECT substr(date,1,4) y, CAST(substr(date,6,2) AS INTEGER) m, AVG(price_inr_per_kg) mean, COUNT(price_inr_per_kg) n
     FROM ${TABLE[market]} WHERE price_inr_per_kg IS NOT NULL${w.sql} GROUP BY y, m ORDER BY y, m`,
    w.params
  );
  const overall = all(
    db,
    `SELECT CAST(substr(date,6,2) AS INTEGER) m, AVG(price_inr_per_kg) mean, COUNT(price_inr_per_kg) n FROM ${TABLE[market]} WHERE price_inr_per_kg IS NOT NULL${w.sql} GROUP BY m ORDER BY m`,
    w.params
  );
  const years = [...new Set(rows.map((r) => r.y))].sort();
  const series = years.map((y) => {
    const mine = rows.filter((r) => r.y === y);
    const months = Array.from({ length: 12 }, (_, i) => mine.find((r) => r.m === i + 1));
    const present = mine.map((r) => r.m);
    const yearMean = mean(mine.map((r) => r.mean));
    return {
      year: y,
      monthsCovered: present.length,
      partial: present.length < 12,
      coverage: rangeLabel(present),
      n: mine.reduce((a, r) => a + r.n, 0),
      means: months.map((c) => c ? c.mean : null),
      // null = no valid observation (never 0, never interpolated)
      counts: months.map((c) => c ? c.n : 0),
      index: months.map((c) => c && yearMean ? c.mean / yearMean * 100 : null)
    };
  });
  const all_ym = rows.map((r) => `${r.y}-${String(r.m).padStart(2, "0")}`);
  const first = all_ym[0], last = all_ym[all_ym.length - 1];
  const gaps = [];
  if (first) {
    let [y, m] = first.split("-").map(Number);
    const [ey, em] = last.split("-").map(Number);
    while (y < ey || y === ey && m <= em) {
      const k = `${y}-${String(m).padStart(2, "0")}`;
      if (!all_ym.includes(k)) gaps.push(k);
      if (++m > 12) {
        m = 1;
        y++;
      }
    }
  }
  return {
    commodity: commodity ?? "All commodities (unweighted average)",
    market,
    filters: f,
    units: "INR/kg",
    months: MONTH_NAMES,
    years: series,
    overall: MONTH_NAMES.map((name, i) => {
      const o = overall.find((x) => x.m === i + 1);
      return { month: name, mean: o?.mean ?? null, n: o?.n ?? 0 };
    }),
    n: rows.reduce((a, r) => a + r.n, 0),
    dateRange: { from: first ?? null, to: last ?? null },
    gapMonths: gaps,
    indexNote: "Index = month mean \xF7 the year's own mean of available monthly means \xD7 100. It removes the year-to-year price level so the within-year pattern can be compared."
  };
}
function yearOnYear(db, commodity, f) {
  const w = where(f, commodity);
  const per = { retail: [], wholesale: [] };
  for (const m of MARKETS2) per[m] = all(db, `SELECT date, price_inr_per_kg v FROM ${TABLE[m]} WHERE price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`, w.params);
  const yrs = [...per.retail, ...per.wholesale].map((r) => Number(r.date.slice(0, 4)));
  const y0 = yrs.length ? Math.min(...yrs) : 0, y1 = yrs.length ? Math.max(...yrs) : -1;
  const build = (m) => {
    const byYear = /* @__PURE__ */ new Map();
    for (const r of per[m]) {
      const y = Number(r.date.slice(0, 4));
      (byYear.get(y) ?? byYear.set(y, []).get(y)).push(r);
    }
    const out = [];
    for (let y = y0; y <= y1; y++) {
      const rs = byYear.get(y) ?? [];
      const months = [...new Set(rs.map((r) => Number(r.date.slice(5, 7))))].sort((a, b) => a - b);
      const avg2 = mean(rs.map((r) => r.v));
      const prevRs = byYear.get(y - 1) ?? [];
      const prevAvg = mean(prevRs.map((r) => r.v));
      let reason = null;
      if (!rs.length) reason = `No valid ${m} data in ${y}.`;
      else if (y === y0) reason = "First year in the selection: no prior year to compare with.";
      else if (!prevRs.length) reason = `No valid ${m} data in ${y - 1}, so no change can be calculated.`;
      else if (prevAvg === 0) reason = `The ${y - 1} average is zero, so a percentage change is undefined.`;
      const yoy = reason ? null : pctChange(avg2, prevAvg);
      let lfl = { pct: null, commonMonths: [], label: null, currentMean: null, priorMean: null, nCurrent: 0, nPrior: 0 };
      if (rs.length && prevRs.length) {
        const prevMonths = new Set(prevRs.map((r) => Number(r.date.slice(5, 7))));
        const common = months.filter((mm) => prevMonths.has(mm));
        if (common.length) {
          const cur = rs.filter((r) => common.includes(Number(r.date.slice(5, 7)))).map((r) => r.v);
          const pri = prevRs.filter((r) => common.includes(Number(r.date.slice(5, 7)))).map((r) => r.v);
          lfl = { pct: pctChange(mean(cur), mean(pri)), commonMonths: common, label: rangeLabel(common), currentMean: mean(cur), priorMean: mean(pri), nCurrent: cur.length, nPrior: pri.length };
        }
      }
      out.push({
        year: y,
        n: rs.length,
        mean: avg2,
        monthsCovered: months.length,
        partial: months.length > 0 && months.length < 12,
        coverage: rs.length ? rangeLabel(months) : null,
        yoyPct: yoy,
        yoyReason: reason,
        likeForLike: lfl
      });
    }
    return out;
  };
  return {
    commodity,
    filters: f,
    units: "INR/kg (wholesale converted from INR/quintal \xF7 100)",
    method: "YoY % = (annual average \u2212 prior-year annual average) \xF7 prior-year annual average \xD7 100, using the arithmetic mean of all valid observations in each calendar year.",
    likeForLikeMethod: "Like-for-like repeats the comparison using only calendar months that have valid data in both years, so partial years and missing months do not distort the result.",
    retail: build("retail"),
    wholesale: build("wholesale")
  };
}
function gapTrend(db, commodity, f) {
  const w = where(f, commodity);
  const pairs2 = all(
    db,
    `SELECT substr(date,1,7) ym, COUNT(*) n, AVG(price_inr_per_kg_retail) r, AVG(price_inr_per_kg_wholesale) wh,
            AVG(price_inr_per_kg_retail - price_inr_per_kg_wholesale) gap,
            AVG((price_inr_per_kg_retail - price_inr_per_kg_wholesale) / price_inr_per_kg_wholesale * 100) gap_pct
     FROM matched_comparison WHERE price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL${w.sql} GROUP BY ym`,
    w.params
  );
  const valid = (m) => all(db, `SELECT substr(date,1,7) ym, COUNT(price_inr_per_kg) n FROM ${TABLE[m]} WHERE 1=1${w.sql} GROUP BY ym`, w.params);
  const vr = valid("retail"), vw = valid("wholesale");
  const months = [.../* @__PURE__ */ new Set([...pairs2.map((p) => p.ym), ...vr.filter((x) => x.n).map((x) => x.ym), ...vw.filter((x) => x.n).map((x) => x.ym)])].sort();
  const points = months.map((ym) => {
    const p = pairs2.find((x) => x.ym === ym);
    const r = vr.find((x) => x.ym === ym)?.n ?? 0, wv = vw.find((x) => x.ym === ym)?.n ?? 0, m = p?.n ?? 0;
    return {
      month: ym,
      matched: m,
      retail: p?.r ?? null,
      wholesale: p?.wh ?? null,
      gap: p?.gap ?? null,
      gapPct: p?.gap_pct ?? null,
      retailValid: r,
      wholesaleValid: wv,
      unmatchedRetail: Math.max(0, r - m),
      unmatchedWholesale: Math.max(0, wv - m)
    };
  });
  const totals = points.reduce((a, p) => ({ retailValid: a.retailValid + p.retailValid, wholesaleValid: a.wholesaleValid + p.wholesaleValid, matched: a.matched + p.matched }), { retailValid: 0, wholesaleValid: 0, matched: 0 });
  const overallGap = one(
    db,
    `SELECT AVG(price_inr_per_kg_retail - price_inr_per_kg_wholesale) gap, AVG((price_inr_per_kg_retail - price_inr_per_kg_wholesale) / price_inr_per_kg_wholesale * 100) pct
     FROM matched_comparison WHERE price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL${w.sql}`,
    w.params
  );
  const noPairs = points.filter((p) => p.matched === 0).map((p) => p.month);
  return {
    commodity: commodity ?? "All commodities (unweighted average of matched pairs)",
    filters: f,
    units: "INR/kg (wholesale converted from INR/quintal \xF7 100)",
    method: "Each month: mean retail price, mean wholesale price and mean (retail \u2212 wholesale) over the matched dates only (exact date + commodity, both prices valid). Because both means use the same dates, the monthly gap equals the difference of the plotted lines.",
    points,
    totals: { ...totals, unmatchedRetail: Math.max(0, totals.retailValid - totals.matched), unmatchedWholesale: Math.max(0, totals.wholesaleValid - totals.matched) },
    overallGap: { inrPerKg: overallGap.gap, percentOfWholesale: overallGap.pct },
    monthsWithoutMatchedPairs: noPairs,
    dateRange: { from: months[0] ?? null, to: months[months.length - 1] ?? null },
    disclosure: "Valid observations that have no matching valid observation in the other series on the same date (other series missing, date not recorded, or duplicate key excluded from pairing) are counted but not used in the paired means or the gap. Nothing is estimated or filled in."
  };
}

// backend/src/hypothesis.ts
var T = { retail: "retail_prices", wholesale: "wholesale_prices" };
var SEASONS = ["Winter", "Summer", "Monsoon", "Post-monsoon"];
function logGamma(z) {
  const p = [676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406, 12.507343278686905, -0.13857109526572012, 9984369578019572e-21, 15056327351493116e-23];
  if (z < 0.5) return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  let x = 0.9999999999998099;
  for (let i = 0; i < p.length; i++) x += p[i] / (z + i + 1);
  const t = z + p.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
function betaFraction(a, b, x) {
  const max = 200, eps = 3e-14, tiny = 1e-300;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= max; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < eps) break;
  }
  return h;
}
function regularizedBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log1p(-x));
  if (x < (a + 1) / (a + b + 2)) return bt * betaFraction(a, b, x) / a;
  return 1 - bt * betaFraction(b, a, 1 - x) / b;
}
function tTwoSidedP(t, df) {
  return Math.max(Number.MIN_VALUE, regularizedBeta(df / (df + t * t), df / 2, 0.5));
}
function fRightTailP(f, df1, df2) {
  return Math.max(Number.MIN_VALUE, regularizedBeta(df2 / (df2 + df1 * f), df2 / 2, df1 / 2));
}
function avg(a) {
  return a.reduce((s, x) => s + x, 0) / a.length;
}
function variance2(a) {
  const m = avg(a);
  return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1);
}
function quantileSorted2(a, p) {
  const pos = (a.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}
function seasonFor(date) {
  const m = Number(date.slice(5, 7));
  if (m === 12 || m <= 2) return "Winter";
  if (m <= 5) return "Summer";
  if (m <= 9) return "Monsoon";
  return "Post-monsoon";
}
function filtersSql(f, alias = "") {
  const a = alias ? alias + "." : "";
  const parts = [];
  const params = [];
  if (f.from) {
    parts.push(`${a}date >= ?`);
    params.push(f.from);
  }
  if (f.to) {
    parts.push(`${a}date <= ?`);
    params.push(f.to);
  }
  return { sql: parts.length ? " AND " + parts.join(" AND ") : "", params };
}
function pairedTTest(db, commodity, f) {
  const w = filtersSql(f, "m");
  const rows = db.prepare(`SELECT m.date, m.price_inr_per_kg_retail AS retail, m.price_inr_per_kg_wholesale AS wholesale
    FROM matched_comparison m WHERE m.commodity = ? AND m.price_inr_per_kg_retail IS NOT NULL AND m.price_inr_per_kg_wholesale IS NOT NULL${w.sql} ORDER BY m.date`).all(commodity, ...w.params);
  const diffs = rows.map((r) => r.retail - r.wholesale);
  const n = diffs.length;
  if (n < 2) throw new HttpError(422, `Paired t-test needs at least 2 complete matched dates; found ${n}.`);
  const meanDifference = avg(diffs), sd = Math.sqrt(variance2(diffs)), se = sd / Math.sqrt(n), df = n - 1;
  if (!Number.isFinite(se) || se === 0) {
    return { test: "Paired t-test", commodity, n, df, meanDifference, standardDeviation: sd, standardError: se, tStatistic: null, pValue: null, confidenceInterval95: [meanDifference, meanDifference], alpha: 0.05, significant: null, decision: "All paired differences are identical; the t statistic is undefined (zero standard error).", nullHypothesis: "Mean paired difference (retail \u2212 wholesale) = 0", alternativeHypothesis: "Mean paired difference \u2260 0", interpretation: "The paired differences have zero variation, so a conventional paired t statistic cannot be calculated. Review the observed constant gap." };
  }
  const t = meanDifference / se, p = tTwoSidedP(t, df);
  let lo = 0, hi = 20;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (tTwoSidedP(mid, df) > 0.05) lo = mid;
    else hi = mid;
  }
  const critical = (lo + hi) / 2, margin = critical * se;
  const significant = p < 0.05;
  return {
    test: "Paired t-test",
    commodity,
    n,
    df,
    meanDifference,
    standardDeviation: sd,
    standardError: se,
    tStatistic: t,
    pValue: p,
    confidenceInterval95: [meanDifference - margin, meanDifference + margin],
    alpha: 0.05,
    significant,
    decision: significant ? "Reject H\u2080: the mean paired retail\u2013wholesale price difference is statistically significant at \u03B1 = 0.05." : "Fail to reject H\u2080: insufficient evidence of a non-zero mean paired price difference at \u03B1 = 0.05.",
    nullHypothesis: "Mean paired difference (retail \u2212 wholesale) = 0",
    alternativeHypothesis: "Mean paired difference \u2260 0",
    interpretation: `Across ${n.toLocaleString("en-IN")} matched dates, retail prices were ${meanDifference >= 0 ? "higher" : "lower"} than wholesale prices by an average of \u20B9${Math.abs(meanDifference).toFixed(2)}/kg. ${significant ? "The difference is statistically significant." : "The result is not statistically significant."}`,
    assumptionNote: "Pairs are matched by commodity and date. The paired t-test assumes independent pairs and an approximately normal distribution of paired differences (or a sufficiently large sample). Daily observations may be serially correlated, so the reported p-value can be optimistic; interpret it as a conventional test, not a time-series-adjusted result."
  };
}
function seasonalAnova(db, commodity, f, market) {
  const w = filtersSql(f);
  const rows = db.prepare(`SELECT date, price_inr_per_kg AS price FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`).all(commodity, ...w.params);
  const grouped = new Map(SEASONS.map((s) => [s, []]));
  for (const r of rows) grouped.get(seasonFor(r.date)).push(r.price);
  const groups = SEASONS.map((season) => ({ season, values: grouped.get(season) })).filter((g) => g.values.length > 0);
  if (groups.length < 2 || groups.some((g) => g.values.length < 2)) throw new HttpError(422, "One-way ANOVA needs at least two seasons with at least two valid observations each in the selected date range.");
  const all2 = groups.flatMap((g) => g.values), grand = avg(all2), k = groups.length, n = all2.length;
  const ssBetween = groups.reduce((s, g) => s + g.values.length * (avg(g.values) - grand) ** 2, 0);
  const ssWithin = groups.reduce((s, g) => {
    const m = avg(g.values);
    return s + g.values.reduce((v, x) => v + (x - m) ** 2, 0);
  }, 0);
  const dfBetween = k - 1, dfWithin = n - k, msBetween = ssBetween / dfBetween, msWithin = ssWithin / dfWithin;
  const fStat = msWithin === 0 ? null : msBetween / msWithin;
  const p = fStat === null ? null : fRightTailP(fStat, dfBetween, dfWithin);
  const significant = p === null ? null : p < 0.05;
  const etaSquared = ssBetween + ssWithin > 0 ? ssBetween / (ssBetween + ssWithin) : 0;
  return {
    test: "One-way ANOVA",
    commodity,
    market,
    n,
    groups: groups.map((g) => ({ season: g.season, observations: g.values.length, mean: avg(g.values), standardDeviation: g.values.length > 1 ? Math.sqrt(variance2(g.values)) : null, median: quantileSorted2([...g.values].sort((a, b) => a - b), 0.5) })),
    k,
    grandMean: grand,
    ssBetween,
    ssWithin,
    dfBetween,
    dfWithin,
    msBetween,
    msWithin,
    fStatistic: fStat,
    pValue: p,
    etaSquared,
    alpha: 0.05,
    significant,
    nullHypothesis: "All seasonal mean prices are equal.",
    alternativeHypothesis: "At least one seasonal mean price differs.",
    decision: significant === null ? "F statistic is undefined because within-season variation is zero." : significant ? "Reject H\u2080: at least one seasonal mean differs at \u03B1 = 0.05." : "Fail to reject H\u2080: insufficient evidence that seasonal mean prices differ at \u03B1 = 0.05.",
    interpretation: significant === null ? "The test could not be evaluated because within-season variation is zero." : significant ? `There is statistically significant evidence that the mean ${market} price for ${commodity} differs across seasons. ANOVA does not identify which seasons differ; a post-hoc test is needed for pairwise comparisons.` : `The data do not provide sufficient evidence that mean ${market} prices for ${commodity} differ across seasons.`,
    assumptionNote: "This is a conventional one-way ANOVA over daily observations grouped by season (Winter: Dec\u2013Feb; Summer: Mar\u2013May; Monsoon: Jun\u2013Sep; Post-monsoon: Oct\u2013Nov). It assumes independent observations, approximately normal residuals and similar group variances. Daily prices can be autocorrelated and seasonal groups pool multiple years; use a time-series/mixed-effects model for stronger inference. A significant result means at least one mean differs, not that every season differs."
  };
}
function gammaPQ(a, x) {
  if (x <= 0) return { p: 0, q: 1 };
  const gln = logGamma(a);
  if (x < a + 1) {
    let ap = a, sum2 = 1 / a, del = sum2;
    for (let n = 0; n < 1e3; n++) {
      ap += 1;
      del *= x / ap;
      sum2 += del;
      if (Math.abs(del) < Math.abs(sum2) * 1e-15) break;
    }
    const p = sum2 * Math.exp(-x + a * Math.log(x) - gln);
    return { p, q: 1 - p };
  }
  const tiny = 1e-300;
  let b = x + 1 - a, c = 1 / tiny, d = 1 / b, h = d;
  for (let i = 1; i < 1e3; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  const q = Math.exp(-x + a * Math.log(x) - gln) * h;
  return { p: 1 - q, q };
}
function chiSqRightTailP(x, df) {
  return Math.min(1, Math.max(Number.MIN_VALUE, gammaPQ(df / 2, x / 2).q));
}
function tCritical(df, alpha = 0.05) {
  let lo = 0, hi = 50;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (tTwoSidedP(mid, df) > alpha) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
function availableYears(db, commodity, market) {
  const rows = db.prepare(`SELECT DISTINCT substr(date,1,4) AS y FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL ORDER BY y`).all(commodity);
  return rows.map((r) => Number(r.y));
}
function twoSampleTTest(db, commodity, market, yearA, yearB) {
  if (!Number.isInteger(yearA) || !Number.isInteger(yearB)) throw new HttpError(400, "yearA and yearB must be whole calendar years, e.g. 2019 and 2023.");
  if (yearA === yearB) throw new HttpError(400, "Choose two different years to compare.");
  const get = (y) => db.prepare(`SELECT price_inr_per_kg AS price FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL AND date >= ? AND date <= ?`).all(commodity, `${y}-01-01`, `${y}-12-31`).map((r) => r.price);
  const a = get(yearA), b = get(yearB);
  if (a.length < 2 || b.length < 2) throw new HttpError(422, `Two-sample t-test needs at least 2 valid observations in each year; found ${a.length} (${yearA}) and ${b.length} (${yearB}).`);
  const mA = avg(a), mB = avg(b), vA = variance2(a), vB = variance2(b), nA = a.length, nB = b.length;
  const seA = vA / nA, seB = vB / nB, se = Math.sqrt(seA + seB), diff = mB - mA;
  const base = {
    test: "Two-sample (Welch) t-test",
    commodity,
    market,
    yearA,
    yearB,
    alpha: 0.05,
    groups: [{ year: yearA, observations: nA, mean: mA, standardDeviation: Math.sqrt(vA) }, { year: yearB, observations: nB, mean: mB, standardDeviation: Math.sqrt(vB) }],
    meanDifference: diff,
    nullHypothesis: `Mean ${market} price in ${yearA} = mean ${market} price in ${yearB}`,
    alternativeHypothesis: `Mean ${market} prices in ${yearA} and ${yearB} are different`
  };
  if (!Number.isFinite(se) || se === 0) return { ...base, df: null, standardError: se, tStatistic: null, pValue: null, confidenceInterval95: null, cohensD: null, significant: null, decision: "Both samples have zero variation; the t statistic is undefined.", interpretation: "The test could not be evaluated because there is no variation within the two samples." };
  const df = (seA + seB) ** 2 / (seA ** 2 / (nA - 1) + seB ** 2 / (nB - 1));
  const t = diff / se, p = tTwoSidedP(t, df), crit = tCritical(df), significant = p < 0.05;
  const pooledSd = Math.sqrt(((nA - 1) * vA + (nB - 1) * vB) / (nA + nB - 2));
  const d = pooledSd > 0 ? diff / pooledSd : null;
  return {
    ...base,
    df,
    standardError: se,
    tStatistic: t,
    pValue: p,
    confidenceInterval95: [diff - crit * se, diff + crit * se],
    cohensD: d,
    significant,
    decision: significant ? "Reject H\u2080: the mean prices of the two years differ significantly at \u03B1 = 0.05." : "Fail to reject H\u2080: insufficient evidence that the two yearly mean prices differ at \u03B1 = 0.05.",
    interpretation: `The mean ${market} price of ${commodity} was \u20B9${mA.toFixed(2)}/kg in ${yearA} (n = ${nA.toLocaleString("en-IN")}) and \u20B9${mB.toFixed(2)}/kg in ${yearB} (n = ${nB.toLocaleString("en-IN")}), a change of ${diff >= 0 ? "+" : "\u2212"}\u20B9${Math.abs(diff).toFixed(2)}/kg. ${significant ? "This difference is statistically significant." : "This difference is not statistically significant."}`,
    assumptionNote: "Welch's t-test does not assume equal variances, but it does assume independent observations and roughly normal data (or large samples). Daily prices within a year are autocorrelated, so the p-value is optimistic; Cohen's d (about 0.2 small, 0.5 medium, 0.8 large) is shown to indicate practical size."
  };
}
var BANDS = ["Low", "Medium", "High"];
function chiSquareIndependence(db, commodity, f, market, by) {
  if (by !== "season" && by !== "year") throw new HttpError(400, "Invalid 'by': use 'season' or 'year'.");
  const w = filtersSql(f);
  const rows = db.prepare(`SELECT date, price_inr_per_kg AS price FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`).all(commodity, ...w.params);
  if (rows.length < 30) throw new HttpError(422, `Chi-square test needs at least 30 valid observations; found ${rows.length}.`);
  const sorted = rows.map((r2) => r2.price).sort((a, b) => a - b);
  const q1 = quantileSorted2(sorted, 1 / 3), q2 = quantileSorted2(sorted, 2 / 3);
  if (q1 === q2) throw new HttpError(422, "Prices show too little variation to form Low/Medium/High price bands in this range.");
  const band = (p2) => p2 <= q1 ? 0 : p2 <= q2 ? 1 : 2;
  const label = (d) => by === "season" ? seasonFor(d) : d.slice(0, 4);
  const rowKeys = by === "season" ? [...SEASONS] : [...new Set(rows.map((r2) => r2.date.slice(0, 4)))].sort();
  const counts = new Map(rowKeys.map((k) => [k, [0, 0, 0]]));
  for (const r2 of rows) counts.get(label(r2.date))[band(r2.price)]++;
  const used = rowKeys.filter((k) => counts.get(k).reduce((s, x) => s + x, 0) > 0);
  if (used.length < 2) throw new HttpError(422, "Chi-square test needs observations in at least two categories.");
  const N = rows.length;
  const rowTot = used.map((k) => counts.get(k).reduce((s, x) => s + x, 0));
  const colTot = [0, 1, 2].map((j) => used.reduce((s, k) => s + counts.get(k)[j], 0));
  let chi = 0, minExp = Infinity, lowCells = 0;
  const table = used.map((k, i) => {
    const observed = counts.get(k);
    const expected = [0, 1, 2].map((j) => rowTot[i] * colTot[j] / N);
    const residuals = [0, 1, 2].map((j) => {
      const e = expected[j];
      chi += (observed[j] - e) ** 2 / e;
      minExp = Math.min(minExp, e);
      if (e < 5) lowCells++;
      return (observed[j] - e) / Math.sqrt(e * (1 - rowTot[i] / N) * (1 - colTot[j] / N));
    });
    return { category: k, observed, expected, residuals, total: rowTot[i] };
  });
  const r = used.length, c = 3, df = (r - 1) * (c - 1), p = chiSqRightTailP(chi, df), significant = p < 0.05;
  const cramersV = Math.sqrt(chi / (N * Math.min(r - 1, c - 1)));
  const strength = cramersV < 0.1 ? "negligible" : cramersV < 0.3 ? "weak" : cramersV < 0.5 ? "moderate" : "strong";
  const what = by === "season" ? "season" : "calendar year";
  return {
    test: "Chi-square test of independence",
    commodity,
    market,
    by,
    n: N,
    rows: r,
    columns: c,
    bandLabels: BANDS,
    bandCutoffs: { lowUpTo: q1, mediumUpTo: q2 },
    columnTotals: colTot,
    table,
    chiSquare: chi,
    df,
    pValue: p,
    cramersV,
    effectStrength: strength,
    minExpected: minExp,
    cellsBelowFive: lowCells,
    assumptionMet: lowCells === 0,
    alpha: 0.05,
    significant,
    nullHypothesis: `Price level (Low / Medium / High) is independent of ${what}.`,
    alternativeHypothesis: `Price level is associated with ${what}.`,
    decision: significant ? "Reject H\u2080: price level and " + what + " are statistically associated at \u03B1 = 0.05." : "Fail to reject H\u2080: insufficient evidence of an association between price level and " + what + " at \u03B1 = 0.05.",
    interpretation: `Each of the ${N.toLocaleString("en-IN")} ${market} observations of ${commodity} was classified as Low (\u2264 \u20B9${q1.toFixed(2)}/kg), Medium (\u2264 \u20B9${q2.toFixed(2)}/kg) or High (above that) using the tercile cut-offs of the selected range. \u03C7\xB2 = ${chi.toFixed(2)} with ${df} degrees of freedom. ${significant ? `The association with ${what} is statistically significant; Cram\xE9r's V = ${cramersV.toFixed(3)} indicates a ${strength} association.` : `No statistically significant association with ${what} was found.`}`,
    assumptionNote: "Chi-square assumes independent observations and expected counts of at least 5 in every cell (checked above). Daily prices are serially correlated, so the effective sample size is smaller than n and the p-value is optimistic; rely on Cram\xE9r's V (0.1 weak, 0.3 moderate, 0.5 strong) for practical size. Price bands are derived from the data (terciles), so each band holds about one third of observations by construction. Standardized residuals beyond \xB12 mark cells that depart most from independence."
  };
}
var MONTH_NAMES2 = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];
function medianOf(vals) {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  return quantileSorted2(s, 0.5);
}
function wilcoxonSignedRankTest(db, commodity, market = "retail", matching = "calendar_month", preFrom = "2019-01-01", preTo = "2020-02-29", postFrom = "2020-03-01", postTo = "2021-12-31") {
  if (matching !== "calendar_month" && matching !== "sequential") {
    throw new HttpError(400, "Invalid matching mode: use 'calendar_month' or 'sequential'.");
  }
  if (preFrom >= preTo) throw new HttpError(400, "Pre-COVID start date must be before end date.");
  if (postFrom >= postTo) throw new HttpError(400, "Post-COVID start date must be before end date.");
  if (preTo > postFrom) throw new HttpError(400, "Pre-COVID period must not overlap with Post-COVID period.");
  const pairs2 = [];
  const preObsCount = db.prepare(`SELECT COUNT(*) n FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`).get(commodity, preFrom, preTo).n;
  const postObsCount = db.prepare(`SELECT COUNT(*) n FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`).get(commodity, postFrom, postTo).n;
  if (preObsCount === 0 || postObsCount === 0) {
    throw new HttpError(422, `Wilcoxon test needs observations in both periods; found ${preObsCount} Pre-COVID and ${postObsCount} Post-COVID for ${commodity}.`);
  }
  if (matching === "calendar_month") {
    for (let m = 1; m <= 12; m++) {
      const mm = m.toString().padStart(2, "0");
      const preRows = db.prepare(`SELECT price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND substr(date,6,2) = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`).all(commodity, mm, preFrom, preTo).map((r) => r.p);
      const postRows = db.prepare(`SELECT price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND substr(date,6,2) = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`).all(commodity, mm, postFrom, postTo).map((r) => r.p);
      if (preRows.length > 0 && postRows.length > 0) {
        const prePrice = medianOf(preRows);
        const postPrice = medianOf(postRows);
        const diff = postPrice - prePrice;
        pairs2.push({
          index: m,
          label: MONTH_NAMES2[m - 1],
          prePrice,
          postPrice,
          diff,
          absDiff: Math.abs(diff),
          rank: null,
          signedRank: null,
          direction: Math.abs(diff) < 1e-6 ? "unchanged" : diff > 0 ? "increase" : "decrease"
        });
      }
    }
  } else {
    const preMonths = db.prepare(`SELECT substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL ORDER BY date`).all(commodity, preFrom, preTo);
    const postMonths = db.prepare(`SELECT substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL ORDER BY date`).all(commodity, postFrom, postTo);
    const groupYm = (rows) => {
      const map = /* @__PURE__ */ new Map();
      for (const r of rows) {
        if (!map.has(r.ym)) map.set(r.ym, []);
        map.get(r.ym).push(r.p);
      }
      return [...map.entries()].map(([ym, vals]) => ({ ym, median: medianOf(vals) }));
    };
    const preList = groupYm(preMonths);
    const postList = groupYm(postMonths);
    const K = Math.min(preList.length, postList.length);
    for (let k = 0; k < K; k++) {
      const prePrice = preList[k].median;
      const postPrice = postList[k].median;
      const diff = postPrice - prePrice;
      pairs2.push({
        index: k + 1,
        label: `Month ${k + 1} (${preList[k].ym} vs ${postList[k].ym})`,
        prePrice,
        postPrice,
        diff,
        absDiff: Math.abs(diff),
        rank: null,
        signedRank: null,
        direction: Math.abs(diff) < 1e-6 ? "unchanged" : diff > 0 ? "increase" : "decrease"
      });
    }
  }
  const nPairs = pairs2.length;
  if (nPairs < 3) {
    throw new HttpError(422, `Wilcoxon signed-rank test requires at least 3 matched monthly observations; found ${nPairs}.`);
  }
  const nonZero = pairs2.filter((p) => p.direction !== "unchanged");
  const Nr = nonZero.length;
  const nZero = nPairs - Nr;
  const nPositive = pairs2.filter((p) => p.direction === "increase").length;
  const nNegative = pairs2.filter((p) => p.direction === "decrease").length;
  if (Nr < 3) {
    throw new HttpError(422, `Wilcoxon signed-rank test requires at least 3 non-zero paired differences; found ${Nr} (all or nearly all differences are zero).`);
  }
  nonZero.sort((a, b) => a.absDiff - b.absDiff);
  let i = 0;
  const tieCounts = [];
  while (i < Nr) {
    let j = i + 1;
    while (j < Nr && Math.abs(nonZero[j].absDiff - nonZero[i].absDiff) < 1e-6) j++;
    const count = j - i;
    const avgRank = i + 1 + (count - 1) / 2;
    for (let k = i; k < j; k++) {
      nonZero[k].rank = avgRank;
      nonZero[k].signedRank = nonZero[k].diff > 0 ? avgRank : -avgRank;
    }
    if (count > 1) tieCounts.push(count);
    i = j;
  }
  let wPlus = 0, wMinus = 0;
  for (const item of nonZero) {
    if (item.diff > 0) wPlus += item.rank;
    else wMinus += item.rank;
  }
  const wStatistic = Math.min(wPlus, wMinus);
  const expectedW = Nr * (Nr + 1) / 4;
  const tieSum = tieCounts.reduce((s, t) => s + (t ** 3 - t), 0);
  const varW = (Nr * (Nr + 1) * (2 * Nr + 1) - 0.5 * tieSum) / 24;
  const standardDeviationW = Math.sqrt(varW);
  const diffFromMean = Math.abs(wPlus - expectedW);
  const zStatistic = standardDeviationW > 0 ? Math.max(0, diffFromMean - 0.5) / standardDeviationW * (wPlus >= expectedW ? 1 : -1) : 0;
  const pValue = chiSqRightTailP(zStatistic ** 2, 1);
  const significant = pValue < 0.05;
  const rankBiserialCorrelation = wPlus + wMinus > 0 ? (wPlus - wMinus) / (wPlus + wMinus) : 0;
  const absR = Math.abs(rankBiserialCorrelation);
  const effectStrength = absR < 0.1 ? "negligible" : absR < 0.3 ? "small" : absR < 0.5 ? "moderate" : "large";
  const walshAverages = [];
  for (let a = 0; a < Nr; a++) {
    for (let b = a; b < Nr; b++) {
      walshAverages.push((nonZero[a].diff + nonZero[b].diff) / 2);
    }
  }
  const hodgesLehmannEstimate = medianOf(walshAverages);
  const medianDiff = medianOf(pairs2.map((p) => p.diff));
  const meanDiff = avg(pairs2.map((p) => p.diff));
  const nullHypothesis = "Median paired price difference between Pre-COVID and Post-COVID periods is zero (D\u0303 = 0).";
  const alternativeHypothesis = "Median paired price difference between Pre-COVID and Post-COVID periods is not zero (D\u0303 \u2260 0).";
  const decision = significant ? "Reject H\u2080: the median paired price difference between the Pre-COVID and Post-COVID periods differs significantly from zero at \u03B1 = 0.05." : "Fail to reject H\u2080: insufficient evidence of a non-zero median price difference between Pre-COVID and Post-COVID periods at \u03B1 = 0.05.";
  const directionWord = medianDiff > 0 ? "higher" : medianDiff < 0 ? "lower" : "unchanged";
  const interpretation = `Across ${nPairs} matched monthly observations for ${commodity} (${market}), prices were ${directionWord} after COVID-19 in ${nPositive} of ${nPairs} matched months (median difference: ${medianDiff >= 0 ? "+" : "\u2212"}\u20B9${Math.abs(medianDiff).toFixed(2)}/kg; Hodges-Lehmann location shift: ${hodgesLehmannEstimate >= 0 ? "+" : "\u2212"}\u20B9${Math.abs(hodgesLehmannEstimate).toFixed(2)}/kg). Wilcoxon W = ${wStatistic.toFixed(1)} (W\u207A = ${wPlus.toFixed(1)}, W\u207B = ${wMinus.toFixed(1)}, z = ${zStatistic.toFixed(3)}, p = ${pValue < 1e-4 ? "< 0.0001" : pValue.toFixed(4)}). ${significant ? `The price change after COVID-19 is statistically significant (rank-biserial r = ${rankBiserialCorrelation.toFixed(3)}, indicating a ${effectStrength} effect).` : "The observed difference between the two periods is not statistically significant at \u03B1 = 0.05."}`;
  const assumptionNote = "The Wilcoxon signed-rank test is a non-parametric test for paired data that does not require normal distribution of differences. To resolve temporal autocorrelation inherent in daily food prices, observations are aggregated into matched monthly medians (calendar month matching controls for agricultural seasonality). Note that historical events during 2020\u20132021 include both COVID-19 supply chain disruptions and broader macroeconomic factors.";
  return {
    test: "Wilcoxon signed-rank test",
    commodity,
    market,
    matching,
    prePeriod: { from: preFrom, to: preTo, label: "Pre-COVID (Jan 2019 \u2013 Feb 2020)", observations: preObsCount },
    postPeriod: { from: postFrom, to: postTo, label: "Post-COVID (Mar 2020 \u2013 Dec 2021)", observations: postObsCount },
    nPairs,
    nEffective: Nr,
    nPositive,
    nNegative,
    nZero,
    wStatistic,
    wPlus,
    wMinus,
    expectedW,
    standardDeviationW,
    zStatistic,
    pValue,
    alpha: 0.05,
    significant,
    rankBiserialCorrelation,
    effectStrength,
    medianDifference: medianDiff,
    hodgesLehmannEstimate,
    meanDifference: meanDiff,
    pairs: pairs2,
    nullHypothesis,
    alternativeHypothesis,
    decision,
    interpretation,
    assumptionNote
  };
}
function kruskalWallisTest(db, commodity, market = "retail", aggregation = "monthly_median", years) {
  if (!["monthly_median", "monthly_mean", "daily"].includes(aggregation)) {
    throw new HttpError(400, "Invalid aggregation: use 'monthly_median', 'monthly_mean', or 'daily'.");
  }
  const allAvailable = availableYears(db, commodity, market);
  const selectedYears = (years && years.length > 0 ? years : allAvailable).filter((y) => allAvailable.includes(y)).sort();
  if (selectedYears.length < 3) {
    throw new HttpError(400, `Kruskal-Wallis H test requires at least 3 years to compare; found ${selectedYears.length}.`);
  }
  const rawGroups = [];
  for (const y of selectedYears) {
    const rows = db.prepare(`SELECT date, substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL ORDER BY date`).all(commodity, `${y}-01-01`, `${y}-12-31`);
    if (rows.length === 0) continue;
    let vals = [];
    if (aggregation === "daily") {
      vals = rows.map((r) => r.p);
    } else {
      const byYm = /* @__PURE__ */ new Map();
      for (const r of rows) {
        if (!byYm.has(r.ym)) byYm.set(r.ym, []);
        byYm.get(r.ym).push(r.p);
      }
      vals = [...byYm.values()].map((arr) => aggregation === "monthly_median" ? medianOf(arr) : avg(arr));
    }
    if (vals.length >= 2) {
      rawGroups.push({ year: y, values: vals });
    }
  }
  const k = rawGroups.length;
  if (k < 3) {
    throw new HttpError(422, `Kruskal-Wallis H test requires at least 3 valid yearly groups with at least 2 observations each; found ${k}.`);
  }
  const pooled = [];
  rawGroups.forEach((g, gi) => {
    g.values.forEach((v) => pooled.push({ year: g.year, groupIndex: gi, val: v, rank: 0 }));
  });
  const N = pooled.length;
  pooled.sort((a, b) => a.val - b.val);
  let i = 0;
  const tieCounts = [];
  while (i < N) {
    let j = i + 1;
    while (j < N && Math.abs(pooled[j].val - pooled[i].val) < 1e-6) j++;
    const count = j - i;
    const avgRank = i + 1 + (count - 1) / 2;
    for (let m = i; m < j; m++) pooled[m].rank = avgRank;
    if (count > 1) tieCounts.push(count);
    i = j;
  }
  const expectedRank = (N + 1) / 2;
  const groups = rawGroups.map((g, gi) => {
    const ranks = pooled.filter((x) => x.groupIndex === gi).map((x) => x.rank);
    const rankSum = ranks.reduce((s, r) => s + r, 0);
    const n_j = g.values.length;
    const meanRank = rankSum / n_j;
    const sortedVals = [...g.values].sort((a, b) => a - b);
    const q1 = quantileSorted2(sortedVals, 0.25);
    const q3 = quantileSorted2(sortedVals, 0.75);
    const iqr = q3 - q1;
    return {
      year: g.year,
      observations: n_j,
      rankSum,
      meanRank,
      expectedRank,
      mean: avg(g.values),
      median: medianOf(g.values),
      standardDeviation: n_j > 1 ? Math.sqrt(variance2(g.values)) : null,
      q1,
      q3,
      iqr,
      min: sortedVals[0],
      max: sortedVals[sortedVals.length - 1]
    };
  });
  const sumSq = groups.reduce((s, g) => s + g.rankSum ** 2 / g.observations, 0);
  const hUnadjusted = 12 / (N * (N + 1)) * sumSq - 3 * (N + 1);
  const tieSum = tieCounts.reduce((s, t) => s + (t ** 3 - t), 0);
  const tieFactor = N > 1 ? 1 - tieSum / (N ** 3 - N) : 1;
  const hTieCorrected = tieFactor > 0 ? hUnadjusted / tieFactor : hUnadjusted;
  const df = k - 1;
  const pValue = chiSqRightTailP(hTieCorrected, df);
  const significant = pValue < 0.05;
  const epsilonSquared = N - k > 0 ? Math.max(0, Math.min(1, (hTieCorrected - k + 1) / (N - k))) : 0;
  const effectStrength = epsilonSquared < 0.01 ? "negligible" : epsilonSquared < 0.06 ? "small" : epsilonSquared < 0.14 ? "moderate" : "large";
  const numComparisons = k * (k - 1) / 2;
  const pooledVar = N * (N + 1) / 12 - (N > 1 ? tieSum / (12 * (N - 1)) : 0);
  const pairwiseDunn = [];
  for (let a = 0; a < k; a++) {
    for (let b = a + 1; b < k; b++) {
      const gA = groups[a], gB = groups[b];
      const se = Math.sqrt(Math.max(1e-12, pooledVar * (1 / gA.observations + 1 / gB.observations)));
      const diffMeanRank = Math.abs(gA.meanRank - gB.meanRank);
      const z = diffMeanRank / se;
      const pUnadj = chiSqRightTailP(z ** 2, 1);
      const pAdj = Math.min(1, pUnadj * numComparisons);
      pairwiseDunn.push({
        pair: `${gA.year} vs ${gB.year}`,
        yearA: gA.year,
        yearB: gB.year,
        meanRankA: gA.meanRank,
        meanRankB: gB.meanRank,
        diffMeanRank,
        standardError: se,
        zStatistic: z,
        pValueUnadjusted: pUnadj,
        pValueAdjusted: pAdj,
        significant: pAdj < 0.05
      });
    }
  }
  const sortedByRank = [...groups].sort((a, b) => b.meanRank - a.meanRank);
  const highestGroup = sortedByRank[0];
  const lowestGroup = sortedByRank[sortedByRank.length - 1];
  const nullHypothesis = "Price distributions are identical across all selected years.";
  const alternativeHypothesis = "At least one year has a different food price distribution.";
  const decision = significant ? "Reject H\u2080: food price distributions differ significantly across the selected years at \u03B1 = 0.05." : "Fail to reject H\u2080: insufficient evidence of differing food price distributions across years at \u03B1 = 0.05.";
  const aggLabel = aggregation === "monthly_median" ? "monthly medians (controlling for temporal dependence)" : aggregation === "monthly_mean" ? "monthly means" : "daily observations";
  const interpretation = `Across the ${k} years (${selectedYears.join(", ")}; total N = ${N} ${aggLabel}) for ${commodity} (${market}), Kruskal-Wallis H = ${hTieCorrected.toFixed(2)} with df = ${df} (p = ${pValue < 1e-4 ? "< 0.0001" : pValue.toFixed(4)}). ${significant ? `The difference in food price distributions across years is statistically significant (\u03B5\xB2 = ${epsilonSquared.toFixed(3)}, indicating a ${effectStrength} effect). The highest price rank occurred in ${highestGroup.year} (mean rank ${highestGroup.meanRank.toFixed(1)}, median \u20B9${highestGroup.median.toFixed(2)}/kg), while the lowest occurred in ${lowestGroup.year} (mean rank ${lowestGroup.meanRank.toFixed(1)}, median \u20B9${lowestGroup.median.toFixed(2)}/kg). See Dunn's post-hoc comparisons below for specific year pairs that differ.` : "The data do not show statistically significant differences in price distributions across the selected years at \u03B1 = 0.05."}`;
  const assumptionNote = "The Kruskal-Wallis H test is a non-parametric alternative to one-way ANOVA by ranks. It does not assume normal distribution of prices or equal variances. Evaluating monthly medians addresses temporal dependence by aggregating serially correlated daily prices into independent monthly points. Pairwise post-hoc comparisons use Dunn's test with family-wise Bonferroni correction.";
  return {
    test: "Kruskal-Wallis H test",
    commodity,
    market,
    aggregation,
    k,
    n: N,
    availableYears: allAvailable,
    selectedYears,
    groups,
    hStatistic: hUnadjusted,
    hTieCorrected,
    df,
    pValue,
    alpha: 0.05,
    significant,
    epsilonSquared,
    effectStrength,
    pairwiseDunn,
    nullHypothesis,
    alternativeHypothesis,
    decision,
    interpretation,
    assumptionNote
  };
}
function mannKendallTrendTest(db, commodity, market = "retail", aggregation = "monthly_mean", f = {}) {
  if (aggregation !== "monthly_mean" && aggregation !== "monthly_median") {
    throw new HttpError(400, "Invalid aggregation: use 'monthly_mean' or 'monthly_median'.");
  }
  const w = filtersSql(f);
  const rows = db.prepare(`SELECT substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`).all(commodity, ...w.params);
  if (rows.length === 0) {
    throw new HttpError(422, `No price records found for ${commodity} in the selected range.`);
  }
  const byYm = /* @__PURE__ */ new Map();
  for (const r of rows) {
    if (!byYm.has(r.ym)) byYm.set(r.ym, []);
    byYm.get(r.ym).push(r.p);
  }
  const sortedYm = [...byYm.keys()].sort();
  const series = sortedYm.map((ym, idx) => ({
    index: idx + 1,
    ym,
    price: aggregation === "monthly_median" ? medianOf(byYm.get(ym)) : avg(byYm.get(ym))
  }));
  const n = series.length;
  if (n < 4) {
    throw new HttpError(422, `Mann-Kendall trend test requires at least 4 monthly observations; found ${n}.`);
  }
  const prices2 = series.map((s) => s.price);
  let sStat = 0;
  for (let k = 0; k < n - 1; k++) {
    for (let j = k + 1; j < n; j++) {
      const diff = prices2[j] - prices2[k];
      if (diff > 1e-6) sStat += 1;
      else if (diff < -1e-6) sStat -= 1;
    }
  }
  const sortedPrices = [...prices2].sort((a, b) => a - b);
  let pIdx = 0;
  let tieSum = 0;
  let tiePairs = 0;
  const tieGroups = [];
  while (pIdx < n) {
    let next = pIdx + 1;
    while (next < n && Math.abs(sortedPrices[next] - sortedPrices[pIdx]) < 1e-6) next++;
    const count = next - pIdx;
    if (count > 1) {
      tieGroups.push(count);
      tieSum += count * (count - 1) * (2 * count + 5);
      tiePairs += count * (count - 1) / 2;
    }
    pIdx = next;
  }
  const varS = (n * (n - 1) * (2 * n + 5) - tieSum) / 18;
  const standardDeviationS = Math.sqrt(Math.max(1e-12, varS));
  let zStatistic = 0;
  if (sStat > 0) {
    zStatistic = (sStat - 1) / standardDeviationS;
  } else if (sStat < 0) {
    zStatistic = (sStat + 1) / standardDeviationS;
  } else {
    zStatistic = 0;
  }
  const pValue = chiSqRightTailP(zStatistic ** 2, 1);
  const significant = pValue < 0.05;
  const totalPairs = n * (n - 1) / 2;
  const denomTau = Math.sqrt(Math.max(1e-12, totalPairs * (totalPairs - tiePairs)));
  const tau = denomTau > 0 ? sStat / denomTau : 0;
  const pairwiseSlopes = [];
  for (let k = 0; k < n - 1; k++) {
    for (let j = k + 1; j < n; j++) {
      const slope = (prices2[j] - prices2[k]) / (j - k);
      pairwiseSlopes.push(slope);
    }
  }
  const sensSlopeMonthly = medianOf(pairwiseSlopes);
  const sensSlopeAnnual = sensSlopeMonthly * 12;
  const intercepts = prices2.map((p, idx) => p - sensSlopeMonthly * (idx + 1));
  const intercept = medianOf(intercepts);
  const timeSeries = series.map((s) => ({
    index: s.index,
    ym: s.ym,
    price: s.price,
    fitted: intercept + sensSlopeMonthly * s.index
  }));
  const trend = !significant ? "no_trend" : zStatistic > 0 ? "increasing" : "decreasing";
  const trendLabel = trend === "increasing" ? "Statistically significant increasing trend" : trend === "decreasing" ? "Statistically significant decreasing trend" : "No statistically significant monotonic trend (stable / fluctuating)";
  const nullHypothesis = "There is no monotonic trend in food prices over time (prices are stationary / random).";
  const alternativeHypothesis = "There is a statistically significant monotonic increasing or decreasing trend in food prices over time.";
  const decision = significant ? `Reject H\u2080: prices show a statistically significant ${trend} monotonic trend over time at \u03B1 = 0.05.` : "Fail to reject H\u2080: insufficient evidence of a monotonic price trend over time at \u03B1 = 0.05.";
  const interpretation = `Across the ${n} monthly time points (${sortedYm[0]} to ${sortedYm[sortedYm.length - 1]}) for ${commodity} (${market}), Kendall's S = ${sStat} with Kendall's \u03C4 = ${tau.toFixed(3)} and Z = ${zStatistic.toFixed(3)} (p = ${pValue < 1e-4 ? "< 0.0001" : pValue.toFixed(4)}). Sen's slope estimates a rate of change of ${sensSlopeMonthly >= 0 ? "+" : "\u2212"}\u20B9${Math.abs(sensSlopeMonthly).toFixed(3)}/kg per month (${sensSlopeAnnual >= 0 ? "+" : "\u2212"}\u20B9${Math.abs(sensSlopeAnnual).toFixed(2)}/kg annualized). ${significant ? `The ${trend} trend is statistically significant.` : "The observed trend is not statistically significant at \u03B1 = 0.05."}`;
  const assumptionNote = "The Mann-Kendall test is a non-parametric rank test for monotonic trends. It does not assume a normal distribution or linear relationship, and is robust to outliers and missing values. Sen's slope provides a median-based estimator of the magnitude of change. Monthly aggregation controls for daily autocorrelation.";
  return {
    test: "Mann-Kendall Trend Test",
    commodity,
    market,
    aggregation,
    n,
    from: sortedYm[0],
    to: sortedYm[sortedYm.length - 1],
    sStatistic: sStat,
    varS,
    standardDeviationS,
    zStatistic,
    pValue,
    alpha: 0.05,
    significant,
    tau,
    sensSlopeMonthly,
    sensSlopeAnnual,
    intercept,
    trend,
    trendLabel,
    timeSeries,
    nullHypothesis,
    alternativeHypothesis,
    decision,
    interpretation,
    assumptionNote
  };
}
function friedmanTest(db, commodity, market = "retail", aggregation = "monthly_mean", years) {
  if (aggregation !== "monthly_mean" && aggregation !== "monthly_median") {
    throw new HttpError(400, "Invalid aggregation: use 'monthly_mean' or 'monthly_median'.");
  }
  const allAvailable = availableYears(db, commodity, market);
  const selectedYears = (years && years.length > 0 ? years : allAvailable).filter((y) => allAvailable.includes(y)).sort();
  if (selectedYears.length < 3) {
    throw new HttpError(400, `Friedman test requires at least 3 years to compare; found ${selectedYears.length}.`);
  }
  const k = selectedYears.length;
  const monthlyData = /* @__PURE__ */ new Map();
  for (let m = 1; m <= 12; m++) monthlyData.set(m, /* @__PURE__ */ new Map());
  for (const y of selectedYears) {
    const rows = db.prepare(`SELECT substr(date, 6, 2) AS mm, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`).all(commodity, `${y}-01-01`, `${y}-12-31`);
    const byMonth = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const m = Number(r.mm);
      if (!byMonth.has(m)) byMonth.set(m, []);
      byMonth.get(m).push(r.p);
    }
    for (const [m, vals] of byMonth.entries()) {
      if (vals.length > 0) {
        const val = aggregation === "monthly_median" ? medianOf(vals) : avg(vals);
        monthlyData.get(m).set(y, val);
      }
    }
  }
  const commonMonths = [];
  for (let m = 1; m <= 12; m++) {
    const yearMap = monthlyData.get(m);
    if (selectedYears.every((y) => yearMap.has(y))) {
      commonMonths.push(m);
    }
  }
  const b = commonMonths.length;
  if (b < 3) {
    throw new HttpError(422, `Friedman test requires at least 3 common calendar months across all selected years; found ${b}. Adjust selected years or use a period with balanced data.`);
  }
  const matrix = [];
  let sumTies = 0;
  for (const m of commonMonths) {
    const yearMap = monthlyData.get(m);
    const yearPrices = selectedYears.map((y) => ({ year: y, price: yearMap.get(y) }));
    const sorted = [...yearPrices].sort((a, b2) => a.price - b2.price);
    const ranks = {};
    const prices2 = {};
    let i = 0;
    while (i < k) {
      let j = i + 1;
      while (j < k && Math.abs(sorted[j].price - sorted[i].price) < 1e-6) j++;
      const count = j - i;
      const avgRank = i + 1 + (count - 1) / 2;
      for (let idx = i; idx < j; idx++) {
        ranks[sorted[idx].year] = avgRank;
      }
      if (count > 1) {
        sumTies += count ** 3 - count;
      }
      i = j;
    }
    for (const yp of yearPrices) {
      prices2[yp.year] = yp.price;
    }
    matrix.push({
      monthIndex: m,
      monthName: MONTH_NAMES2[m - 1],
      prices: prices2,
      ranks
    });
  }
  const yearRanks = selectedYears.map((y) => {
    let rankSum = 0;
    const pricesList = [];
    for (const row of matrix) {
      rankSum += row.ranks[y];
      pricesList.push(row.prices[y]);
    }
    const meanRank = rankSum / b;
    const sortedP = [...pricesList].sort((a, b2) => a - b2);
    return {
      year: y,
      rankSum,
      meanRank,
      meanPrice: avg(pricesList),
      medianPrice: medianOf(pricesList),
      minPrice: sortedP[0],
      maxPrice: sortedP[sortedP.length - 1]
    };
  });
  const sumRankSquares = yearRanks.reduce((s, yr) => s + yr.rankSum ** 2, 0);
  const qUnadjusted = 12 / (b * k * (k + 1)) * sumRankSquares - 3 * b * (k + 1);
  const denomTies = b * k * (k ** 2 - 1);
  const tieFactor = denomTies > 0 ? 1 - sumTies / denomTies : 1;
  const qTieCorrected = tieFactor > 0 ? qUnadjusted / tieFactor : qUnadjusted;
  const df = k - 1;
  const pValue = chiSqRightTailP(qTieCorrected, df);
  const significant = pValue < 0.05;
  const kendallsW = b * (k - 1) > 0 ? Math.max(0, Math.min(1, qUnadjusted / (b * (k - 1)))) : 0;
  const concordanceStrength = kendallsW < 0.1 ? "negligible" : kendallsW < 0.3 ? "weak" : kendallsW < 0.5 ? "moderate" : "strong";
  const numComparisons = k * (k - 1) / 2;
  const seRanks = Math.sqrt(k * (k + 1) / (6 * b));
  const pairwiseComparisons = [];
  for (let a = 0; a < k; a++) {
    for (let c = a + 1; c < k; c++) {
      const yA = yearRanks[a], yB = yearRanks[c];
      const diffMeanRank = Math.abs(yA.meanRank - yB.meanRank);
      const z = diffMeanRank / seRanks;
      const pUnadj = chiSqRightTailP(z ** 2, 1);
      const pAdj = Math.min(1, pUnadj * numComparisons);
      pairwiseComparisons.push({
        pair: `${yA.year} vs ${yB.year}`,
        yearA: yA.year,
        yearB: yB.year,
        meanRankA: yA.meanRank,
        meanRankB: yB.meanRank,
        diffMeanRank,
        standardError: seRanks,
        zStatistic: z,
        pValueUnadjusted: pUnadj,
        pValueAdjusted: pAdj,
        significant: pAdj < 0.05
      });
    }
  }
  const sortedByMeanRank = [...yearRanks].sort((a, b2) => b2.meanRank - a.meanRank);
  const highestYear = sortedByMeanRank[0];
  const lowestYear = sortedByMeanRank[sortedByMeanRank.length - 1];
  const nullHypothesis = "Price distributions are identical across all selected years when controlling for calendar month.";
  const alternativeHypothesis = "At least one year differs significantly in price level across matched calendar months.";
  const decision = significant ? "Reject H\u2080: food prices differ significantly across the selected years when controlling for calendar months at \u03B1 = 0.05." : "Fail to reject H\u2080: insufficient evidence of price differences across years after controlling for calendar months at \u03B1 = 0.05.";
  const interpretation = `Across the ${k} years (${selectedYears.join(", ")}) evaluated over ${b} matched calendar months (${matrix.map((m) => m.monthName).join(", ")}) for ${commodity} (${market}), Friedman Q = ${qTieCorrected.toFixed(2)} with df = ${df} (p = ${pValue < 1e-4 ? "< 0.0001" : pValue.toFixed(4)}). Kendall's W = ${kendallsW.toFixed(3)} indicates ${concordanceStrength} rank concordance across months. The highest ranked price occurred in ${highestYear.year} (mean rank ${highestYear.meanRank.toFixed(1)}, median \u20B9${highestYear.medianPrice.toFixed(2)}/kg), while the lowest occurred in ${lowestYear.year} (mean rank ${lowestYear.meanRank.toFixed(1)}, median \u20B9${lowestYear.medianPrice.toFixed(2)}/kg). ${significant ? "The differences between years are statistically significant." : "The differences between years are not statistically significant at \u03B1 = 0.05."}`;
  const assumptionNote = "The Friedman test is a non-parametric alternative to repeated-measures ANOVA. It treats each calendar month as a matching block, controlling for seasonality while comparing price ranks across calendar years. It assumes identical treatment conditions within blocks and mutual independence of blocks.";
  return {
    test: "Friedman Test",
    commodity,
    market,
    aggregation,
    k,
    blocks: b,
    commonMonths: matrix.map((m) => m.monthName),
    availableYears: allAvailable,
    selectedYears,
    qStatistic: qUnadjusted,
    qTieCorrected,
    df,
    pValue,
    alpha: 0.05,
    significant,
    kendallsW,
    concordanceStrength,
    matrix,
    yearRanks,
    pairwiseComparisons,
    nullHypothesis,
    alternativeHypothesis,
    decision,
    interpretation,
    assumptionNote
  };
}
function leveneTest(db, commodity, market = "retail", variant = "brown_forsythe", aggregation = "monthly_mean", years) {
  if (variant !== "brown_forsythe" && variant !== "classic_levene") {
    throw new HttpError(400, "Invalid variant: use 'brown_forsythe' or 'classic_levene'.");
  }
  if (!["monthly_mean", "monthly_median", "daily"].includes(aggregation)) {
    throw new HttpError(400, "Invalid aggregation: use 'monthly_mean', 'monthly_median', or 'daily'.");
  }
  const allAvailable = availableYears(db, commodity, market);
  const selectedYears = (years && years.length > 0 ? years : allAvailable).filter((y) => allAvailable.includes(y)).sort();
  if (selectedYears.length < 2) {
    throw new HttpError(400, `Levene's test requires at least 2 years to compare; found ${selectedYears.length}.`);
  }
  const rawGroups = [];
  for (const y of selectedYears) {
    const rows = db.prepare(`SELECT date, substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL ORDER BY date`).all(commodity, `${y}-01-01`, `${y}-12-31`);
    if (rows.length === 0) continue;
    let vals = [];
    if (aggregation === "daily") {
      vals = rows.map((r) => r.p);
    } else {
      const byYm = /* @__PURE__ */ new Map();
      for (const r of rows) {
        if (!byYm.has(r.ym)) byYm.set(r.ym, []);
        byYm.get(r.ym).push(r.p);
      }
      vals = [...byYm.values()].map((arr) => aggregation === "monthly_median" ? medianOf(arr) : avg(arr));
    }
    if (vals.length >= 2) {
      rawGroups.push({ year: y, values: vals });
    }
  }
  const k = rawGroups.length;
  if (k < 2) {
    throw new HttpError(422, `Levene's test requires at least 2 groups with at least 2 observations each; found ${k}.`);
  }
  const totalN = rawGroups.reduce((s, g) => s + g.values.length, 0);
  const groupDeviations = [];
  let grandSumZ = 0;
  for (const g of rawGroups) {
    const center = variant === "brown_forsythe" ? medianOf(g.values) : avg(g.values);
    const z = g.values.map((val) => Math.abs(val - center));
    const meanZ = avg(z);
    grandSumZ += z.reduce((s, x) => s + x, 0);
    groupDeviations.push({ year: g.year, z, meanZ, center });
  }
  const grandMeanZ = grandSumZ / totalN;
  let ssBetween = 0;
  let ssWithin = 0;
  for (const gd of groupDeviations) {
    const n_i = gd.z.length;
    ssBetween += n_i * (gd.meanZ - grandMeanZ) ** 2;
    for (const val of gd.z) {
      ssWithin += (val - gd.meanZ) ** 2;
    }
  }
  const df1 = k - 1;
  const df2 = totalN - k;
  const msBetween = df1 > 0 ? ssBetween / df1 : 0;
  const msWithin = df2 > 0 ? ssWithin / df2 : 0;
  const wStatistic = msWithin > 1e-12 ? msBetween / msWithin : 0;
  const pValue = msWithin > 1e-12 ? fRightTailP(wStatistic, df1, df2) : 1;
  const significant = pValue < 0.05;
  const groups = rawGroups.map((g, idx) => {
    const gd = groupDeviations[idx];
    const n_i = g.values.length;
    const m = avg(g.values);
    const med = medianOf(g.values);
    const v = variance2(g.values);
    const sd = Math.sqrt(v);
    const mad = medianOf(g.values.map((x) => Math.abs(x - med)));
    const cv = m > 0 ? sd / m * 100 : 0;
    const sortedP = [...g.values].sort((a, b) => a - b);
    return {
      year: g.year,
      observations: n_i,
      mean: m,
      median: med,
      variance: v,
      standardDeviation: sd,
      mad,
      cv,
      meanDeviation: gd.meanZ,
      min: sortedP[0],
      max: sortedP[sortedP.length - 1]
    };
  });
  const sortedByVar = [...groups].sort((a, b) => b.variance - a.variance);
  const mostVolatile = sortedByVar[0];
  const leastVolatile = sortedByVar[sortedByVar.length - 1];
  const variantName = variant === "brown_forsythe" ? "Brown-Forsythe Test (median-centered Levene)" : "Classic Levene's Test (mean-centered)";
  const nullHypothesis = "Food price variances (volatility) are equal across all selected years (homoscedasticity).";
  const alternativeHypothesis = "At least one year has a significantly different food price variance (heteroscedasticity).";
  const decision = significant ? "Reject H\u2080: food price volatility differs significantly across the selected years at \u03B1 = 0.05 (heteroscedasticity confirmed)." : "Fail to reject H\u2080: insufficient evidence that food price volatility differs across years at \u03B1 = 0.05 (equal variances / price stability).";
  const aggWord = aggregation === "monthly_mean" ? "monthly means" : aggregation === "monthly_median" ? "monthly medians" : "daily prices";
  const interpretation = `Across the ${k} years (${selectedYears.join(", ")}; total N = ${totalN} ${aggWord}) for ${commodity} (${market}), ${variantName} statistic W = ${wStatistic.toFixed(2)} with df = (${df1}, ${df2}) (p = ${pValue < 1e-4 ? "< 0.0001" : pValue.toFixed(4)}). The highest price volatility was observed in ${mostVolatile.year} (SD = \u20B9${mostVolatile.standardDeviation.toFixed(2)}/kg, CV = ${mostVolatile.cv.toFixed(1)}%, MAD = \u20B9${mostVolatile.mad.toFixed(2)}/kg), while the lowest occurred in ${leastVolatile.year} (SD = \u20B9${leastVolatile.standardDeviation.toFixed(2)}/kg, CV = ${leastVolatile.cv.toFixed(1)}%, MAD = \u20B9${leastVolatile.mad.toFixed(2)}/kg). ${significant ? "Price volatility differs significantly across years." : "Price volatility is statistically stable across the evaluated years at \u03B1 = 0.05."}`;
  const assumptionNote = "Levene's test evaluates the equality of variances (homoscedasticity) across multiple groups. The Brown-Forsythe variant replaces the group mean with the group median, providing robust type I error control when food price distributions are skewed or non-normal. Rejecting H\u2080 indicates that price volatility (dispersion) changed substantially between calendar years.";
  return {
    test: "Levene's Test for Equality of Variances",
    variant,
    variantName,
    commodity,
    market,
    aggregation,
    k,
    n: totalN,
    availableYears: allAvailable,
    selectedYears,
    groups,
    ssBetween,
    ssWithin,
    df1,
    df2,
    msBetween,
    msWithin,
    wStatistic,
    pValue,
    alpha: 0.05,
    significant,
    mostVolatileYear: mostVolatile.year,
    leastVolatileYear: leastVolatile.year,
    nullHypothesis,
    alternativeHypothesis,
    decision,
    interpretation,
    assumptionNote
  };
}

// backend/src/server.ts
var PUBLIC_DIR = process.env.PUBLIC_DIR ?? path2.join(APP_ROOT, "dist", "public");
var MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json"
};
function createApp() {
  const { db, report: seedReport } = initDatabase();
  const registry = new CommodityRegistry(db);
  const routes = [];
  const get = (pattern, h) => routes.push({ re: new RegExp("^" + pattern + "$"), h });
  get("/api/health", () => ({ status: "ok", database: DB_PATH, seed: seedReport, time: (/* @__PURE__ */ new Date()).toISOString() }));
  get("/api/overview", () => overview(db));
  get("/api/commodities", () => ({ count: registry.list().length, commodities: listCommodities(db) }));
  get("/api/commodities/([^/]+)/analysis", (q, [name]) => commodityAnalysis(db, registry.require(decodeURIComponent(name)), parseRange(q)));
  get("/api/trends", (q) => {
    const g = q.get("granularity") ?? "monthly";
    if (!GRANULARITIES.includes(g)) throw new HttpError(400, `Invalid granularity. Use one of: ${GRANULARITIES.join(", ")}.`);
    return trends(db, { commodity: registry.optional(q.get("commodity")), f: parseRange(q), granularity: g });
  });
  get("/api/statistics", (q) => statistics(db, registry.require(q.get("commodity")), parseRange(q)));
  get("/api/statistics/correlations", (q) => allCorrelations(db, parseRange(q)));
  get("/api/statistical-tests/paired-t", (q) => pairedTTest(db, registry.require(q.get("commodity")), parseRange(q)));
  get("/api/statistical-tests/anova", (q) => seasonalAnova(db, registry.require(q.get("commodity")), parseRange(q), parseMarket(q)));
  get("/api/statistical-tests/two-sample-t", (q) => {
    const c = registry.require(q.get("commodity")), m = parseMarket(q), years = availableYears(db, c, m);
    const yA = q.get("yearA") ? Number(q.get("yearA")) : years[0], yB = q.get("yearB") ? Number(q.get("yearB")) : years[years.length - 1];
    return { ...twoSampleTTest(db, c, m, yA, yB), availableYears: years };
  });
  get("/api/statistical-tests/chi-square", (q) => chiSquareIndependence(db, registry.require(q.get("commodity")), parseRange(q), parseMarket(q), q.get("by") ?? "season"));
  get("/api/statistical-tests/wilcoxon", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const matching = q.get("matching") ?? "calendar_month";
    const preFrom = q.get("preFrom") ?? "2019-01-01";
    const preTo = q.get("preTo") ?? "2020-02-29";
    const postFrom = q.get("postFrom") ?? "2020-03-01";
    const postTo = q.get("postTo") ?? "2021-12-31";
    return wilcoxonSignedRankTest(db, commodity, market, matching, preFrom, preTo, postFrom, postTo);
  });
  get("/api/statistical-tests/kruskal-wallis", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const aggregation = q.get("aggregation") ?? "monthly_median";
    const yearsParam = q.get("years");
    const years = yearsParam ? yearsParam.split(",").map(Number).filter((n) => Number.isInteger(n)) : void 0;
    return kruskalWallisTest(db, commodity, market, aggregation, years);
  });
  get("/api/statistical-tests/mann-kendall", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const aggregation = q.get("aggregation") ?? "monthly_mean";
    const f = parseRange(q);
    return mannKendallTrendTest(db, commodity, market, aggregation, f);
  });
  get("/api/statistical-tests/friedman", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const aggregation = q.get("aggregation") ?? "monthly_mean";
    const yearsParam = q.get("years");
    const years = yearsParam ? yearsParam.split(",").map(Number).filter((n) => Number.isInteger(n)) : void 0;
    return friedmanTest(db, commodity, market, aggregation, years);
  });
  get("/api/statistical-tests/levene", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const variant = q.get("variant") ?? "brown_forsythe";
    const aggregation = q.get("aggregation") ?? "monthly_mean";
    const yearsParam = q.get("years");
    const years = yearsParam ? yearsParam.split(",").map(Number).filter((n) => Number.isInteger(n)) : void 0;
    return leveneTest(db, commodity, market, variant, aggregation, years);
  });
  get("/api/volatility", (q) => volatilityRanking(db, parseRange(q), parseMarket(q)));
  get("/api/outliers", (q) => {
    const k = Number(q.get("k") ?? 1.5);
    if (![1.5, 3].includes(k)) throw new HttpError(400, "Invalid k: use 1.5 (standard) or 3 (extreme).");
    return outliers(db, parseRange(q), parseMarket(q), k, registry.optional(q.get("commodity")));
  });
  get("/api/charts/scatter", (q) => scatter(db, registry.require(q.get("commodity")), parseRange(q)));
  get("/api/charts/boxplot", (q) => {
    const g = q.get("group") ?? "market";
    if (g !== "market" && g !== "year") throw new HttpError(400, "Invalid group: use 'market' or 'year'.");
    return boxplot(db, registry.require(q.get("commodity")), parseRange(q), g, parseMarket(q));
  });
  get("/api/charts/seasonal-years", (q) => seasonalByYear(db, registry.optional(q.get("commodity")), parseRange(q), parseMarket(q)));
  get("/api/charts/yoy", (q) => yearOnYear(db, registry.require(q.get("commodity")), parseRange(q)));
  get("/api/charts/gap-trend", (q) => gapTrend(db, registry.optional(q.get("commodity")), parseRange(q)));
  get("/api/reports", (q) => report(db, registry.many(q.get("commodities")), parseRange(q)));
  const download = (body, type, filename) => ({ __raw: true, body, type, filename });
  get("/api/export/csv", (q) => {
    const names = registry.many(q.get("commodities")), f = parseRange(q);
    const dataset = q.get("dataset") ?? "records";
    const stamp = `${f.from ?? "start"}_${f.to ?? "end"}`;
    if (dataset === "records") return download(toCsv(recordRows(db, names, f), ["market", "date", "state", "commodity", "original_price", "original_unit", "price_inr_per_kg", "duplicate_date_commodity_flag"]), "text/csv; charset=utf-8", `gujarat_price_records_${stamp}.csv`);
    if (dataset === "summary") return download(toCsv(summaryRows(report(db, names, f))), "text/csv; charset=utf-8", `gujarat_price_summary_${stamp}.csv`);
    if (dataset === "monthly") return download(toCsv(report(db, names, f).monthly), "text/csv; charset=utf-8", `gujarat_price_monthly_${stamp}.csv`);
    throw new HttpError(400, "Invalid dataset: use records, summary or monthly.");
  });
  get("/api/export/json", (q) => {
    const names = registry.many(q.get("commodities")), f = parseRange(q);
    const rep = report(db, names, f);
    if (q.get("includeRecords") === "true") rep.records = recordRows(db, names, f);
    return download(JSON.stringify(rep, null, 2), "application/json; charset=utf-8", `gujarat_price_report_${f.from ?? "start"}_${f.to ?? "end"}.json`);
  });
  function sendJson(res, status, body) {
    const s = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(s);
  }
  function serveStatic(pathname, res) {
    let rel = decodeURIComponent(pathname);
    if (rel === "/") rel = "/index.html";
    const file = path2.normalize(path2.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    let target = file;
    if (!fs2.existsSync(target) || fs2.statSync(target).isDirectory()) target = path2.join(PUBLIC_DIR, "index.html");
    if (!fs2.existsSync(target)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Frontend not built. Run: npm run build");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path2.extname(target)] ?? "application/octet-stream", "Cache-Control": target.endsWith(".html") ? "no-cache" : "public, max-age=3600" });
    fs2.createReadStream(target).pipe(res);
  }
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        if (req.method !== "GET") throw new HttpError(405, "Only GET is supported.");
        for (const r of routes) {
          const m = r.re.exec(url.pathname);
          if (!m) continue;
          const out = r.h(url.searchParams, m.slice(1));
          if (out && out.__raw) {
            res.writeHead(200, { "Content-Type": out.type, "Content-Disposition": `attachment; filename="${out.filename}"`, "Cache-Control": "no-store" });
            res.end(out.body);
          } else sendJson(res, 200, out);
          return;
        }
        throw new HttpError(404, `Unknown API endpoint: ${url.pathname}`);
      }
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed.");
      serveStatic(url.pathname, res);
    } catch (e) {
      if (e instanceof HttpError) sendJson(res, e.status, { error: e.message });
      else {
        console.error(e);
        sendJson(res, 500, { error: "Internal server error." });
      }
    }
  });
  return { server, db, seedReport };
}
var isMain = process.argv[1] && /server\.m?js$|server\.ts$/.test(process.argv[1]);
if (isMain) {
  const port = Number(process.env.PORT ?? 3e3);
  const { server, seedReport } = createApp();
  server.listen(port, () => {
    console.log(`[db] ${DB_PATH}`);
    console.log(`[db] ${seedReport.reason} counts=${JSON.stringify(seedReport.counts)}`);
    console.log(`Gujarat Food Price Analysis running at http://localhost:${port}`);
  });
}
export {
  createApp
};
