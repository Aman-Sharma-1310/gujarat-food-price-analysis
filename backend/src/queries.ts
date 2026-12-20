import type { DatabaseSync } from "node:sqlite";
import { getMeta } from "./db.ts";
import type { Filters } from "./validate.ts";
import {
  describe, pearson, iqrFences, volatilityLevel, VOLATILITY_THRESHOLDS, mean,
  interpretCorrelation, correlationStrength, correlationDirection, CORRELATION_METHOD, interpretSkewness, interpretKurtosis, type Descriptive,
} from "./stats.ts";

export type Market = "retail" | "wholesale";
export const TABLE: Record<Market, string> = { retail: "retail_prices", wholesale: "wholesale_prices" };
const MARKETS: Market[] = ["retail", "wholesale"];
type P = string | number;

export const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function where(f: Filters, commodity?: string, alias = ""): { sql: string; params: P[] } {
  const a = alias ? alias + "." : "";
  const parts: string[] = [];
  const params: P[] = [];
  if (commodity) { parts.push(`${a}commodity = ?`); params.push(commodity); }
  if (f.from) { parts.push(`${a}date >= ?`); params.push(f.from); }
  if (f.to) { parts.push(`${a}date <= ?`); params.push(f.to); }
  return { sql: parts.length ? " AND " + parts.join(" AND ") : "", params };
}

export const all = <T>(db: DatabaseSync, sql: string, params: P[] = []) => db.prepare(sql).all(...params) as T[];
export const one = <T>(db: DatabaseSync, sql: string, params: P[] = []) => db.prepare(sql).get(...params) as T;

function prices(db: DatabaseSync, m: Market, f: Filters, commodity?: string, column: "price_inr_per_kg" | "price" = "price_inr_per_kg"): number[] {
  const w = where(f, commodity);
  return all<{ v: number }>(db, `SELECT ${column} AS v FROM ${TABLE[m]} WHERE ${column} IS NOT NULL${w.sql}`, w.params).map((r) => r.v);
}

function pairs(db: DatabaseSync, f: Filters, commodity?: string) {
  const w = where(f, commodity);
  return all<{ date: string; commodity: string; r: number; w: number }>(db,
    `SELECT date, commodity, price_inr_per_kg_retail AS r, price_inr_per_kg_wholesale AS w FROM matched_comparison
     WHERE price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL${w.sql}`, w.params);
}

// ---------------------------------------------------------------- commodities
export function listCommodities(db: DatabaseSync) {
  const rows = all<any>(db, `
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
    name: r.commodity as string,
    retail: { rows: r.retail_rows, validPrices: r.retail_valid, avgInrPerKg: r.retail_avg, from: r.retail_from, to: r.retail_to },
    wholesale: { rows: r.wholesale_rows, validPrices: r.wholesale_valid, avgInrPerKg: r.wholesale_avg_kg, avgInrPerQuintal: r.wholesale_avg_kg === null ? null : r.wholesale_avg_kg * 100, from: r.wholesale_from, to: r.wholesale_to },
  }));
}

// ------------------------------------------------------------------- overview
/** Calendar months between the market's first and last month that have no rows at all. */
function missingMonths(db: DatabaseSync, m: Market): string[] {
  const have = new Set(all<{ ym: string }>(db, `SELECT DISTINCT substr(date,1,7) ym FROM ${TABLE[m]}`).map((r) => r.ym));
  if (!have.size) return [];
  const sorted = [...have].sort();
  let [y, mo] = sorted[0].split("-").map(Number);
  const [ey, em] = sorted[sorted.length - 1].split("-").map(Number);
  const out: string[] = [];
  while (y < ey || (y === ey && mo <= em)) {
    const key = `${y}-${String(mo).padStart(2, "0")}`;
    if (!have.has(key)) out.push(key);
    if (++mo > 12) { mo = 1; y++; }
  }
  return out;
}

export function overview(db: DatabaseSync) {
  const stat = (m: Market) => one<any>(db, `SELECT COUNT(*) rows, COUNT(price_inr_per_kg) valid,
      SUM(CASE WHEN price_inr_per_kg IS NULL THEN 1 ELSE 0 END) missing, SUM(duplicate_date_commodity) dups,
      MIN(date) dmin, MAX(date) dmax, AVG(price_inr_per_kg) avg_kg, COUNT(DISTINCT commodity) commodities,
      COUNT(DISTINCT substr(date,1,7)) months FROM ${TABLE[m]}`);
  const r = stat("retail"), w = stat("wholesale");
  const commodities = one<{ n: number }>(db, "SELECT COUNT(*) n FROM (SELECT commodity FROM retail_prices UNION SELECT commodity FROM wholesale_prices)").n;
  const ranked = listCommodities(db).filter((c) => c.retail.avgInrPerKg !== null).sort((a, b) => b.retail.avgInrPerKg! - a.retail.avgInrPerKg!);
  const pick = (c: ReturnType<typeof listCommodities>[number]) => ({ name: c.name, retailAvgInrPerKg: c.retail.avgInrPerKg, wholesaleAvgInrPerKg: c.wholesale.avgInrPerKg });
  const yearly = (m: Market) => all<{ y: string; n: number }>(db, `SELECT substr(date,1,4) y, COUNT(*) n FROM ${TABLE[m]} GROUP BY y ORDER BY y`);
  const matched = one<any>(db, `SELECT COUNT(*) rows, SUM(CASE WHEN price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL THEN 1 ELSE 0 END) complete,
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
    { check: "Total observations (retail + wholesale)", expected: (audit.retail?.rows ?? 0) + (audit.wholesale?.rows ?? 0), actual: r.rows + w.rows },
  ].map((v) => ({ ...v, ok: v.expected === v.actual }));
  return {
    coverage: getMeta(db, "coverage"),
    latestDataNote: getMeta(db, "latest_data_note"),
    source: getMeta(db, "source"),
    units: { retail: "INR/kg", wholesaleOriginal: "INR/quintal", wholesaleNormalized: "INR/kg (INR/quintal ÷ 100)" },
    totals: { retailObservations: r.rows, wholesaleObservations: w.rows, totalObservations: r.rows + w.rows, commodities },
    dateRange: {
      from: [r.dmin, w.dmin].sort()[0], to: [r.dmax, w.dmax].sort().reverse()[0],
      retail: { from: r.dmin, to: r.dmax }, wholesale: { from: w.dmin, to: w.dmax },
    },
    averages: {
      retailInrPerKg: r.avg_kg, wholesaleInrPerKg: w.avg_kg, wholesaleInrPerQuintal: w.avg_kg === null ? null : w.avg_kg * 100,
      note: "Unweighted mean of all valid observations across the 22 commodities (a simple benchmark, not a price index).",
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
        audit.important_coverage_note ?? "",
      ].filter(Boolean),
    },
  };
}

// --------------------------------------------------------------------- trends
export type Granularity = "daily" | "monthly" | "quarterly" | "yearly" | "seasonal";
export const GRANULARITIES: Granularity[] = ["daily", "monthly", "quarterly", "yearly", "seasonal"];
const PERIOD_SQL: Record<Granularity, string> = {
  daily: "date",
  monthly: "substr(date,1,7)",
  quarterly: "substr(date,1,4) || '-Q' || ((CAST(substr(date,6,2) AS INTEGER)+2)/3)",
  yearly: "substr(date,1,4)",
  seasonal: "substr(date,6,2)",
};
const SEASON_SQL = `CASE WHEN CAST(substr(date,6,2) AS INTEGER) IN (12,1,2) THEN 'Winter (Dec–Feb)'
  WHEN CAST(substr(date,6,2) AS INTEGER) IN (3,4,5) THEN 'Summer (Mar–May)'
  WHEN CAST(substr(date,6,2) AS INTEGER) IN (6,7,8,9) THEN 'Monsoon (Jun–Sep)' ELSE 'Post-monsoon (Oct–Nov)' END`;

interface TrendPoint {
  period: string; label: string; retail: number | null; wholesale: number | null;
  retailCount: number; wholesaleCount: number; gap: number | null; gapPct: number | null;
  retailMin: number | null; retailMax: number | null; wholesaleMin: number | null; wholesaleMax: number | null;
  retailIndex?: number | null; wholesaleIndex?: number | null;
}

function groupAvg(db: DatabaseSync, m: Market, expr: string, f: Filters, commodity?: string) {
  const w = where(f, commodity);
  return all<{ period: string; avg: number; n: number; mn: number; mx: number }>(db,
    `SELECT ${expr} AS period, AVG(price_inr_per_kg) avg, COUNT(price_inr_per_kg) n, MIN(price_inr_per_kg) mn, MAX(price_inr_per_kg) mx
     FROM ${TABLE[m]} WHERE price_inr_per_kg IS NOT NULL${w.sql} GROUP BY period ORDER BY period`, w.params);
}

export function trends(db: DatabaseSync, p: { commodity?: string; f: Filters; granularity: Granularity }) {
  const expr = PERIOD_SQL[p.granularity];
  const rr = groupAvg(db, "retail", expr, p.f, p.commodity);
  const ww = groupAvg(db, "wholesale", expr, p.f, p.commodity);
  const map = new Map<string, TrendPoint>();
  const ensure = (period: string): TrendPoint => {
    let t = map.get(period);
    if (!t) {
      t = { period, label: p.granularity === "seasonal" ? MONTH_NAMES[Number(period) - 1] : period, retail: null, wholesale: null, retailCount: 0, wholesaleCount: 0, gap: null, gapPct: null, retailMin: null, retailMax: null, wholesaleMin: null, wholesaleMax: null };
      map.set(period, t);
    }
    return t;
  };
  for (const r of rr) { const t = ensure(r.period); t.retail = r.avg; t.retailCount = r.n; t.retailMin = r.mn; t.retailMax = r.mx; }
  for (const r of ww) { const t = ensure(r.period); t.wholesale = r.avg; t.wholesaleCount = r.n; t.wholesaleMin = r.mn; t.wholesaleMax = r.mx; }
  const points = [...map.values()].sort((a, b) => a.period.localeCompare(b.period));
  for (const t of points) if (t.retail !== null && t.wholesale !== null) { t.gap = t.retail - t.wholesale; t.gapPct = (t.gap / t.wholesale) * 100; }
  const out: any = {
    commodity: p.commodity ?? "All commodities (unweighted average)", granularity: p.granularity, filters: p.f,
    units: "INR/kg (wholesale converted from INR/quintal ÷ 100)", points,
  };
  if (p.granularity === "seasonal") {
    const ra = mean(prices(db, "retail", p.f, p.commodity)), wa = mean(prices(db, "wholesale", p.f, p.commodity));
    for (const t of points) {
      t.retailIndex = t.retail !== null && ra ? (t.retail / ra) * 100 : null;
      t.wholesaleIndex = t.wholesale !== null && wa ? (t.wholesale / wa) * 100 : null;
    }
    const sr = groupAvg(db, "retail", SEASON_SQL, p.f, p.commodity), sw = groupAvg(db, "wholesale", SEASON_SQL, p.f, p.commodity);
    const names = ["Winter (Dec–Feb)", "Summer (Mar–May)", "Monsoon (Jun–Sep)", "Post-monsoon (Oct–Nov)"];
    out.seasons = names.map((name) => {
      const a = sr.find((x) => x.period === name), b = sw.find((x) => x.period === name);
      return { season: name, retail: a?.avg ?? null, wholesale: b?.avg ?? null, retailCount: a?.n ?? 0, wholesaleCount: b?.n ?? 0,
        retailIndex: a && ra ? (a.avg / ra) * 100 : null, wholesaleIndex: b && wa ? (b.avg / wa) * 100 : null };
    });
    out.indexNote = "Index = average for the month/season ÷ overall average for the selected filter × 100.";
    const ri = points.filter((t) => t.retailIndex != null);
    if (ri.length) {
      const hi = ri.reduce((a, b) => (b.retailIndex! > a.retailIndex! ? b : a)), lo = ri.reduce((a, b) => (b.retailIndex! < a.retailIndex! ? b : a));
      out.summary = `Retail prices are typically highest in ${hi.label} (index ${hi.retailIndex!.toFixed(1)}) and lowest in ${lo.label} (index ${lo.retailIndex!.toFixed(1)}). Note: seasonal averages also reflect the long-run price trend across years.`;
    }
  }
  return out;
}

// ------------------------------------------------- analysis (single commodity)
function gapStats(db: DatabaseSync, f: Filters, commodity: string) {
  const pr = pairs(db, f, commodity);
  const gaps = pr.map((x) => x.r - x.w);
  const pcts = pr.map((x) => ((x.r - x.w) / x.w) * 100);
  const c = pearson(pr.map((x) => x.r), pr.map((x) => x.w));
  return {
    pairedCount: pr.length,
    meanGapInrPerKg: mean(gaps),
    meanGapPercentOfWholesale: mean(pcts),
    medianGapInrPerKg: describe(gaps).median,
    retailHigherShare: pr.length ? gaps.filter((g) => g > 0).length / pr.length : null,
    correlation: { r: c.r, n: c.n, method: CORRELATION_METHOD, strength: correlationStrength(c.r), direction: correlationDirection(c.r), interpretation: interpretCorrelation(c.r) },
  };
}

export function commodityAnalysis(db: DatabaseSync, commodity: string, f: Filters) {
  const retail = describe(prices(db, "retail", f, commodity));
  const wholesale = describe(prices(db, "wholesale", f, commodity));
  const wholesaleOriginal = describe(prices(db, "wholesale", f, commodity, "price"));
  const gap = gapStats(db, f, commodity);
  const span = (m: Market) => { const w = where(f, commodity); return one<any>(db, `SELECT MIN(date) a, MAX(date) b, COUNT(*) rows, SUM(CASE WHEN price_inr_per_kg IS NULL THEN 1 ELSE 0 END) missing, SUM(duplicate_date_commodity) dups FROM ${TABLE[m]} WHERE 1=1${w.sql}`, w.params); };
  const rs = span("retail"), ws = span("wholesale");
  const meanDiff = retail.mean !== null && wholesale.mean !== null ? retail.mean - wholesale.mean : null;
  return {
    commodity, filters: f,
    units: { retail: "INR/kg", wholesaleNormalized: "INR/kg (÷100)", wholesaleOriginal: "INR/quintal" },
    coverage: { retail: { from: rs.a, to: rs.b, rows: rs.rows, missing: rs.missing ?? 0, flaggedDuplicates: rs.dups ?? 0 }, wholesale: { from: ws.a, to: ws.b, rows: ws.rows, missing: ws.missing ?? 0, flaggedDuplicates: ws.dups ?? 0 } },
    retail, wholesale, wholesaleOriginal,
    difference: {
      meanRetailMinusMeanWholesaleInrPerKg: meanDiff,
      meanDifferencePercentOfWholesale: meanDiff !== null && wholesale.mean ? (meanDiff / wholesale.mean) * 100 : null,
      paired: gap,
      note: "Mean difference uses all valid observations in range; 'paired' uses only dates where both retail and wholesale prices exist.",
    },
    volatility: { cv: retail.cv, level: volatilityLevel(retail.cv), wholesaleCv: wholesale.cv, wholesaleLevel: volatilityLevel(wholesale.cv) },
  };
}

// ------------------------------------------------------ statistics (advanced)
function groupBy<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = key(r); (m.get(k) ?? m.set(k, []).get(k)!).push(r); }
  return m;
}

function rowsFor(db: DatabaseSync, m: Market, f: Filters, commodity?: string) {
  const w = where(f, commodity);
  return all<{ date: string; commodity: string; v: number }>(db, `SELECT date, commodity, price_inr_per_kg AS v FROM ${TABLE[m]} WHERE price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`, w.params);
}

function periodTable(db: DatabaseSync, f: Filters, commodity: string, keyFn: (d: string) => string) {
  const rt = groupBy(rowsFor(db, "retail", f, commodity), (r) => keyFn(r.date));
  const wt = groupBy(rowsFor(db, "wholesale", f, commodity), (r) => keyFn(r.date));
  const keys = [...new Set([...rt.keys(), ...wt.keys()])].sort();
  return keys.map((k) => {
    const a = describe((rt.get(k) ?? []).map((x) => x.v)), b = describe((wt.get(k) ?? []).map((x) => x.v));
    const g = a.mean !== null && b.mean !== null ? a.mean - b.mean : null;
    return { period: k, retail: { n: a.count, mean: a.mean, median: a.median, stdDev: a.stdDev, cv: a.cv, min: a.min, max: a.max },
      wholesale: { n: b.count, mean: b.mean, median: b.median, stdDev: b.stdDev, cv: b.cv, min: b.min, max: b.max }, gap: g, gapPct: g !== null && b.mean ? (g / b.mean) * 100 : null };
  });
}

export function statistics(db: DatabaseSync, commodity: string, f: Filters) {
  const base = commodityAnalysis(db, commodity, f);
  const yearly: any[] = periodTable(db, f, commodity, (d) => d.slice(0, 4));
  yearly.forEach((y, i) => {
    const prev = yearly[i - 1];
    y.retailYoYPct = prev?.retail.mean && y.retail.mean !== null ? ((y.retail.mean - prev.retail.mean) / prev.retail.mean) * 100 : null;
    y.wholesaleYoYPct = prev?.wholesale.mean && y.wholesale.mean !== null ? ((y.wholesale.mean - prev.wholesale.mean) / prev.wholesale.mean) * 100 : null;
  });
  const monthOfYear = periodTable(db, f, commodity, (d) => d.slice(5, 7)).map((m) => ({ ...m, label: MONTH_NAMES[Number(m.period) - 1] }));
  const r = base.retail, w = base.wholesale;
  const interpretations: string[] = [];
  if (r.count) {
    interpretations.push(`Retail ${commodity}: mean ₹${r.mean!.toFixed(2)}/kg, median ₹${r.median!.toFixed(2)}/kg, from ₹${r.min!.toFixed(2)} to ₹${r.max!.toFixed(2)} (range ₹${r.range!.toFixed(2)}).`);
    interpretations.push(`Coefficient of variation ${r.cv!.toFixed(1)}% → ${base.volatility.level} volatility (Low < ${VOLATILITY_THRESHOLDS.lowBelow}%, Moderate ${VOLATILITY_THRESHOLDS.lowBelow}–${VOLATILITY_THRESHOLDS.highAtOrAbove}%, High ≥ ${VOLATILITY_THRESHOLDS.highAtOrAbove}%). Because prices trend over 2019–2024, part of this reflects long-run change, not only short-term swings.`);
    interpretations.push(interpretSkewness(r.skewness));
    interpretations.push(interpretKurtosis(r.kurtosis));
    interpretations.push(`Middle 50% of retail prices lie between ₹${r.q1!.toFixed(2)} and ₹${r.q3!.toFixed(2)} (IQR ₹${r.iqr!.toFixed(2)}).`);
    if (r.mean !== null && r.median !== null && Math.abs(r.mean - r.median) / r.mean > 0.03) interpretations.push(`Mean and median differ by ${(Math.abs(r.mean - r.median) / r.mean * 100).toFixed(1)}%, indicating the mean is influenced by high or low extremes.`);
    interpretations.push(r.modeMeaningful ? `Most frequent retail price: ₹${r.mode!.toFixed(2)}/kg (${r.modeCount} observations).` : "Mode is not meaningful here: no single price repeats often enough to represent the series.");
  } else interpretations.push("No retail observations with a valid price in this range.");
  if (w.count) {
    interpretations.push(`Wholesale (converted): mean ₹${w.mean!.toFixed(2)}/kg (₹${(w.mean! * 100).toFixed(0)}/quintal), CV ${w.cv!.toFixed(1)}% → ${base.volatility.wholesaleLevel} volatility.`);
  }
  const d = base.difference;
  if (d.paired.pairedCount) {
    interpretations.push(`On ${d.paired.pairedCount} matched dates, retail exceeded wholesale by ₹${d.paired.meanGapInrPerKg!.toFixed(2)}/kg on average (${d.paired.meanGapPercentOfWholesale!.toFixed(1)}% of the wholesale price).`);
    interpretations.push(d.paired.correlation.interpretation);
  } else interpretations.push("No matched retail–wholesale pairs in this range, so correlation cannot be computed.");
  return { ...base, yearly, monthOfYear, interpretations };
}

export function allCorrelations(db: DatabaseSync, f: Filters) {
  const g = groupBy(pairs(db, f), (r) => r.commodity);
  const rows = [...g.entries()].map(([commodity, pr]) => {
    const c = pearson(pr.map((x) => x.r), pr.map((x) => x.w));
    return { commodity, r: c.r, n: c.n, method: CORRELATION_METHOD, strength: correlationStrength(c.r), direction: correlationDirection(c.r), interpretation: interpretCorrelation(c.r) };
  }).sort((a, b) => (b.r ?? -2) - (a.r ?? -2));
  return { filters: f, method: CORRELATION_METHOD, description: "Pearson correlation between retail and wholesale INR/kg on dates where both prices exist (matched_comparison, complete pairs only). n = number of matched observations.", rows };
}

// ------------------------------------------------------------------ volatility
export function volatilityRanking(db: DatabaseSync, f: Filters, market: Market) {
  const grouped: Record<Market, Map<string, number[]>> = { retail: new Map(), wholesale: new Map() };
  for (const m of MARKETS) for (const [k, v] of groupBy(rowsFor(db, m, f), (r) => r.commodity)) grouped[m].set(k, v.map((x) => x.v));
  const names = [...new Set([...grouped.retail.keys(), ...grouped.wholesale.keys()])];
  const rows = names.map((name) => {
    const rd = describe(grouped.retail.get(name) ?? []), wd = describe(grouped.wholesale.get(name) ?? []);
    const sel = market === "retail" ? rd : wd;
    return { commodity: name, cv: sel.cv, level: volatilityLevel(sel.cv), mean: sel.mean, stdDev: sel.stdDev, observations: sel.count,
      retailCv: rd.cv, retailLevel: volatilityLevel(rd.cv), wholesaleCv: wd.cv, wholesaleLevel: volatilityLevel(wd.cv) };
  }).filter((r) => r.cv !== null).sort((a, b) => b.cv! - a.cv!).map((r, i) => ({ rank: i + 1, ...r }));
  const counts = { Low: 0, Moderate: 0, High: 0 } as Record<string, number>;
  rows.forEach((r) => counts[r.level!]++);
  return {
    market, filters: f, metric: "Coefficient of variation (CV% = standard deviation ÷ mean × 100)",
    thresholds: [
      { level: "Low", rule: `CV < ${VOLATILITY_THRESHOLDS.lowBelow}%` },
      { level: "Moderate", rule: `${VOLATILITY_THRESHOLDS.lowBelow}% ≤ CV < ${VOLATILITY_THRESHOLDS.highAtOrAbove}%` },
      { level: "High", rule: `CV ≥ ${VOLATILITY_THRESHOLDS.highAtOrAbove}%` },
    ],
    counts, rows,
    interpretation: rows.length ? `${rows[0].commodity} is the most volatile (CV ${rows[0].cv!.toFixed(1)}%) and ${rows[rows.length - 1].commodity} the least (CV ${rows[rows.length - 1].cv!.toFixed(1)}%). CV is computed on raw prices over the selected period, so it includes long-run price changes as well as short-term swings.` : "No data in this range.",
  };
}

// -------------------------------------------------------------------- outliers
export function outliers(db: DatabaseSync, f: Filters, market: Market, k: number, commodity?: string) {
  const rows = rowsFor(db, market, f, commodity);
  const g = groupBy(rows, (r) => r.commodity);
  const summary = [...g.entries()].map(([name, rs]) => {
    const fe = iqrFences(rs.map((x) => x.v), k);
    const out = rs.filter((x) => x.v < fe.lowerFence! || x.v > fe.upperFence!);
    return { commodity: name, observations: rs.length, ...fe, outlierCount: out.length, outlierPercent: (out.length / rs.length) * 100,
      low: out.filter((x) => x.v < fe.lowerFence!).length, high: out.filter((x) => x.v > fe.upperFence!).length, _out: out, _fe: fe };
  }).sort((a, b) => b.outlierCount - a.outlierCount);
  const LIMIT = 500;
  const list = commodity && summary[0] ? summary[0]._out.map((x) => ({ date: x.date, price: x.v, direction: x.v > summary[0]._fe.upperFence! ? "high" : "low" })) : null;
  return {
    market, filters: f, commodity: commodity ?? null, method: `IQR rule: values below Q1 − ${k}×IQR or above Q3 + ${k}×IQR are flagged.`, multiplier: k,
    summary: summary.map(({ _out, _fe, ...rest }) => rest),
    outliers: list ? list.slice(0, LIMIT) : null, outlierListTruncated: list ? list.length > LIMIT : false,
    interpretation: commodity
      ? (summary[0] ? `${summary[0].outlierCount} of ${summary[0].observations} ${market} observations (${summary[0].outlierPercent.toFixed(2)}%) fall outside the IQR fences. Flagged values are statistical outliers, not necessarily errors — they can reflect genuine price spikes (e.g. seasonal vegetable prices or long-run inflation).` : "No observations in this range.")
      : "Select a commodity to list individual flagged observations.",
  };
}

// --------------------------------------------------------------------- reports
/** Whole-dataset quality counts (independent of report filters), queried live from SQLite. */
export function fullDatasetQuality(db: DatabaseSync) {
  const q = (sql: string) => (one<{ n: number }>(db, sql).n ?? 0);
  const retail = q("SELECT COUNT(*) n FROM retail_prices"), wholesale = q("SELECT COUNT(*) n FROM wholesale_prices");
  return {
    scope: "Gujarat state-level data (no district-level observations); historical, Jan 2019 – Aug 2024; not live.",
    retailObservations: retail, wholesaleObservations: wholesale, totalObservations: retail + wholesale,
    missingRetailPrices: q("SELECT COUNT(*) n FROM retail_prices WHERE price_inr_per_kg IS NULL"),
    missingWholesalePrices: q("SELECT COUNT(*) n FROM wholesale_prices WHERE price_inr_per_kg IS NULL"),
    flaggedRetailDuplicateRows: q("SELECT COALESCE(SUM(duplicate_date_commodity),0) n FROM retail_prices"),
    flaggedWholesaleDuplicateRows: q("SELECT COALESCE(SUM(duplicate_date_commodity),0) n FROM wholesale_prices"),
    matchedComparisonRows: q("SELECT COUNT(*) n FROM matched_comparison"),
    note: "Matched comparison rows are a derived pairing table and are not added to the total observation count.",
  };
}

export function report(db: DatabaseSync, commodities: string[], f: Filters) {
  const summaries = commodities.map((c) => {
    const a = commodityAnalysis(db, c, f);
    const ro = outliers(db, f, "retail", 1.5, c).summary[0];
    const wo = outliers(db, f, "wholesale", 1.5, c).summary[0];
    const mt = trends(db, { commodity: c, f, granularity: "monthly" }).points as TrendPoint[];
    const rm = mt.filter((p) => p.retail !== null);
    const first = rm[0], last = rm[rm.length - 1];
    return {
      commodity: c, retail: a.retail, wholesale: a.wholesale, wholesaleOriginal: a.wholesaleOriginal, difference: a.difference, volatility: a.volatility,
      retailOutliers: ro?.outlierCount ?? 0, wholesaleOutliers: wo?.outlierCount ?? 0, coverage: a.coverage,
      change: first && last && first.period !== last.period ? { fromMonth: first.period, toMonth: last.period, fromRetail: first.retail, toRetail: last.retail, pct: ((last.retail! - first.retail!) / first.retail!) * 100 } : null,
    };
  });
  const valid = summaries.filter((s) => s.retail.mean !== null);
  const findings: string[] = [];
  const meta = { coverage: getMeta(db, "coverage") ?? "", latest: getMeta(db, "latest_data_note") ?? "" };
  findings.push(`Coverage: ${meta.coverage}. Data are historical, ending in August 2024; no live or later data is included.`);
  if (valid.length) {
    const byMean = [...valid].sort((a, b) => b.retail.mean! - a.retail.mean!);
    findings.push(`Highest average retail price: ${byMean[0].commodity} (₹${byMean[0].retail.mean!.toFixed(2)}/kg). Lowest: ${byMean[byMean.length - 1].commodity} (₹${byMean[byMean.length - 1].retail.mean!.toFixed(2)}/kg).`);
    const byCv = [...valid].filter((s) => s.retail.cv !== null).sort((a, b) => b.retail.cv! - a.retail.cv!);
    if (byCv.length) {
      findings.push(`Most volatile retail price: ${byCv[0].commodity} (CV ${byCv[0].retail.cv!.toFixed(1)}%, ${byCv[0].volatility.level}). Most stable: ${byCv[byCv.length - 1].commodity} (CV ${byCv[byCv.length - 1].retail.cv!.toFixed(1)}%, ${byCv[byCv.length - 1].volatility.level}).`);
      const lv = { Low: 0, Moderate: 0, High: 0 } as Record<string, number>; byCv.forEach((s) => lv[s.volatility.level!]++);
      findings.push(`Volatility mix (CV thresholds Low < 10%, Moderate 10–25%, High ≥ 25%): ${lv.Low} low, ${lv.Moderate} moderate, ${lv.High} high.`);
    }
    const ch = valid.filter((s) => s.change).sort((a, b) => b.change!.pct - a.change!.pct);
    if (ch.length) findings.push(`Largest retail change between first and last month in range: ${ch[0].commodity} (${ch[0].change!.pct >= 0 ? "+" : ""}${ch[0].change!.pct.toFixed(1)}%, ${ch[0].change!.fromMonth} → ${ch[0].change!.toMonth}). Smallest: ${ch[ch.length - 1].commodity} (${ch[ch.length - 1].change!.pct >= 0 ? "+" : ""}${ch[ch.length - 1].change!.pct.toFixed(1)}%).`);
    const gp = valid.filter((s) => s.difference.paired.meanGapPercentOfWholesale !== null).sort((a, b) => b.difference.paired.meanGapPercentOfWholesale! - a.difference.paired.meanGapPercentOfWholesale!);
    if (gp.length) findings.push(`Widest average retail–wholesale margin: ${gp[0].commodity} (${gp[0].difference.paired.meanGapPercentOfWholesale!.toFixed(1)}% of wholesale). Narrowest: ${gp[gp.length - 1].commodity} (${gp[gp.length - 1].difference.paired.meanGapPercentOfWholesale!.toFixed(1)}%).`);
    const mo = [...valid].sort((a, b) => b.retailOutliers - a.retailOutliers)[0];
    if (mo.retailOutliers > 0) findings.push(`Most IQR outliers in retail prices: ${mo.commodity} (${mo.retailOutliers} observations).`);
  } else findings.push("No retail observations with valid prices match the selected filters.");
  const miss = summaries.reduce((a, s) => a + s.coverage.retail.missing + s.coverage.wholesale.missing, 0);
  const dup = summaries.reduce((a, s) => a + s.coverage.retail.flaggedDuplicates, 0);
  findings.push(`Data quality in this selection: ${miss} records have a missing price (excluded from statistics, not treated as zero); ${dup} retail rows are flagged duplicate date+commodity and are retained.`);
  const monthly = commodities.flatMap((c) => (trends(db, { commodity: c, f, granularity: "monthly" }).points as TrendPoint[]).map((p) => ({
    commodity: c, month: p.period, retailInrPerKg: p.retail, wholesaleInrPerKg: p.wholesale, wholesaleInrPerQuintal: p.wholesale === null ? null : p.wholesale * 100,
    gapInrPerKg: p.gap, retailObservations: p.retailCount, wholesaleObservations: p.wholesaleCount })));
  return {
    title: "Gujarat Food Price Analysis — Report", generatedAt: new Date().toISOString(),
    coverage: meta.coverage, dataNote: meta.latest, source: getMeta(db, "source"),
    units: { retail: "INR/kg", wholesaleOriginal: "INR/quintal", wholesaleNormalized: "INR/kg (INR/quintal ÷ 100)" },
    filters: { commodities, from: f.from ?? null, to: f.to ?? null }, findings, summaries, monthly,
    dataQuality: fullDatasetQuality(db),
  };
}

// --------------------------------------------------------------- export rows
export function recordRows(db: DatabaseSync, commodities: string[], f: Filters) {
  const out: Record<string, string | number | null>[] = [];
  for (const m of MARKETS) {
    const ph = commodities.map(() => "?").join(",");
    const w = where(f);
    const rows = all<any>(db, `SELECT date, state_name, commodity, price, price_unit, price_inr_per_kg, duplicate_date_commodity FROM ${TABLE[m]} WHERE commodity IN (${ph})${w.sql} ORDER BY date, commodity`, [...commodities, ...w.params]);
    for (const r of rows) out.push({ market: m, date: r.date, state: r.state_name, commodity: r.commodity, original_price: r.price, original_unit: r.price_unit, price_inr_per_kg: r.price_inr_per_kg, duplicate_date_commodity_flag: r.duplicate_date_commodity ? "true" : "false" });
  }
  return out.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.commodity).localeCompare(String(b.commodity)) || String(a.market).localeCompare(String(b.market)));
}

export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  const cols = columns ?? (rows[0] ? Object.keys(rows[0]) : []);
  const esc = (v: unknown) => { if (v === null || v === undefined) return ""; const s = String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}

export function summaryRows(rep: ReturnType<typeof report>) {
  return rep.summaries.map((s) => ({
    commodity: s.commodity, retail_observations: s.retail.count, retail_mean_inr_per_kg: s.retail.mean, retail_median: s.retail.median, retail_min: s.retail.min, retail_max: s.retail.max,
    retail_std_dev: s.retail.stdDev, retail_variance: s.retail.variance, retail_cv_percent: s.retail.cv, retail_q1: s.retail.q1, retail_q3: s.retail.q3, retail_iqr: s.retail.iqr, retail_skewness: s.retail.skewness, retail_kurtosis: s.retail.kurtosis,
    wholesale_observations: s.wholesale.count, wholesale_mean_inr_per_kg: s.wholesale.mean, wholesale_mean_inr_per_quintal: s.wholesaleOriginal.mean, wholesale_median_inr_per_kg: s.wholesale.median,
    wholesale_min_inr_per_kg: s.wholesale.min, wholesale_max_inr_per_kg: s.wholesale.max, wholesale_std_dev_inr_per_kg: s.wholesale.stdDev, wholesale_cv_percent: s.wholesale.cv,
    mean_retail_minus_wholesale_inr_per_kg: s.difference.meanRetailMinusMeanWholesaleInrPerKg, paired_mean_gap_percent_of_wholesale: s.difference.paired.meanGapPercentOfWholesale,
    retail_wholesale_pearson_r: s.difference.paired.correlation.r, volatility_level: s.volatility.level, retail_iqr_outliers: s.retailOutliers, wholesale_iqr_outliers: s.wholesaleOutliers,
  }));
}
