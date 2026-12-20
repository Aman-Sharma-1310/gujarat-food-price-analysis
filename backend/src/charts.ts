/**
 * Data preparation for the statistical visualizations (scatter, box plot, seasonal-by-year,
 * year-on-year change, retail–wholesale gap trend).
 * Rules: only valid (non-NULL) prices are used; nothing is interpolated or filled; paired statistics
 * use only the matched_comparison complete pairs; wholesale values are INR/kg (= INR/quintal ÷ 100).
 */
import type { DatabaseSync } from "node:sqlite";
import type { Filters } from "./validate.ts";
import { all, one, where, TABLE, MONTH_NAMES, type Market } from "./queries.ts";
import { pearson, quantileSorted, mean } from "./stats.ts";

const MARKETS: Market[] = ["retail", "wholesale"];

/** Percentage change that never divides by zero/missing. Returns null when it cannot be computed honestly. */
export function pctChange(cur: number | null | undefined, prev: number | null | undefined): number | null {
  if (cur === null || cur === undefined || prev === null || prev === undefined) return null;
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  return ((cur - prev) / Math.abs(prev)) * 100;
}

function rangeLabel(months: number[]): string {
  if (months.length === 12) return "Jan–Dec";
  if (!months.length) return "no months";
  if (months.length === 1) return MONTH_NAMES[months[0] - 1];
  const m = [...months].sort((a, b) => a - b);
  const contiguous = m[m.length - 1] - m[0] + 1 === m.length;
  return contiguous ? `${MONTH_NAMES[m[0] - 1]}–${MONTH_NAMES[m[m.length - 1] - 1]}` : `${m.length} of 12 months (${m.map((x) => MONTH_NAMES[x - 1]).join(", ")})`;
}

// ------------------------------------------------------------------ 1. scatter
export const SCATTER_RULE = "A least-squares line is drawn only when n ≥ 30, wholesale prices vary, and |r| ≥ 0.5.";

export function scatter(db: DatabaseSync, commodity: string, f: Filters) {
  const w = where(f, commodity);
  const rows = all<{ date: string; r: number; w: number }>(db,
    `SELECT date, price_inr_per_kg_retail r, price_inr_per_kg_wholesale w FROM matched_comparison
     WHERE price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL${w.sql} ORDER BY date`, w.params);
  const valid = (m: Market) => one<{ n: number }>(db, `SELECT COUNT(price_inr_per_kg) n FROM ${TABLE[m]} WHERE 1=1${w.sql}`, w.params).n;
  const n = rows.length;
  const xs = rows.map((x) => x.w), ys = rows.map((x) => x.r);
  const c = pearson(xs, ys);
  const mx = mean(xs), my = mean(ys);
  let sxx = 0, sxy = 0;
  if (mx !== null && my !== null) for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  let regression: any = { shown: false, rule: SCATTER_RULE, reason: "", intercept: null, slope: null, rSquared: null };
  if (n < 30) regression.reason = `Only ${n} matched observations (fewer than 30): a fitted line would be unreliable.`;
  else if (sxx === 0) regression.reason = "Wholesale prices do not vary in this selection, so no slope can be estimated.";
  else if (c.r === null || Math.abs(c.r) < 0.5) regression.reason = `|r| = ${c.r === null ? "n/a" : Math.abs(c.r).toFixed(3)} is below 0.5: the relationship is not linear enough for a line to describe it.`;
  else {
    const slope = sxy / sxx;
    regression = { shown: true, rule: SCATTER_RULE, reason: "", slope, intercept: my! - slope * mx!, rSquared: c.r * c.r };
  }
  return {
    commodity, filters: f,
    observationUnit: "One point = one matched date for one commodity in Gujarat (state level).",
    matching: "Exact date + Gujarat + commodity, from the matched comparison table. Only dates with a valid retail AND a valid wholesale price are plotted; unmatched observations are not paired. Duplicate date/commodity keys are excluded by the source pairing.",
    axes: { x: "Wholesale price, INR/kg (original INR/quintal ÷ 100)", y: "Retail price, INR/kg" },
    n, dateRange: { from: rows[0]?.date ?? null, to: rows[n - 1]?.date ?? null },
    correlation: { r: c.r, n: c.n, method: "Pearson product-moment correlation (linear)" },
    regression,
    equalPriceShare: n ? rows.filter((x) => x.r > x.w).length / n : null,
    disclosure: { retailValid: valid("retail"), wholesaleValid: valid("wholesale"), matched: n, retailNotPlotted: valid("retail") - n, wholesaleNotPlotted: valid("wholesale") - n },
    points: rows.map((x) => [x.date, x.r, x.w]),
  };
}

// ----------------------------------------------------------------- 2. box plot
export function boxStats(values: number[], k = 1.5) {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return { n: 0, min: null, q1: null, median: null, q3: null, max: null, iqr: null, lowerFence: null, upperFence: null, whiskerLow: null, whiskerHigh: null, outlierCount: 0, outliers: [] as { value: number; count: number }[] };
  const q1 = quantileSorted(s, 0.25)!, q3 = quantileSorted(s, 0.75)!, iqr = q3 - q1;
  const lowerFence = q1 - k * iqr, upperFence = q3 + k * iqr;
  const inside = s.filter((v) => v >= lowerFence && v <= upperFence);
  const out = s.filter((v) => v < lowerFence || v > upperFence);
  const counts = new Map<number, number>();
  for (const v of out) counts.set(v, (counts.get(v) ?? 0) + 1);
  return {
    n, min: s[0], q1, median: quantileSorted(s, 0.5)!, q3, max: s[n - 1], iqr, lowerFence, upperFence,
    whiskerLow: inside[0], whiskerHigh: inside[inside.length - 1],
    outlierCount: out.length, outliers: [...counts.entries()].map(([value, count]) => ({ value, count })),
  };
}

export function boxplot(db: DatabaseSync, commodity: string, f: Filters, group: "market" | "year", market: Market) {
  const w = where(f, commodity);
  const fetch = (m: Market) => all<{ date: string; v: number }>(db, `SELECT date, price_inr_per_kg v FROM ${TABLE[m]} WHERE price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`, w.params);
  const span = (rows: { date: string }[]) => ({ from: rows[0]?.date ?? null, to: rows[rows.length - 1]?.date ?? null });
  let groups: any[] = [];
  if (group === "market") {
    groups = MARKETS.map((m) => { const rows = fetch(m); return { key: m, label: m === "retail" ? "Retail (INR/kg)" : "Wholesale (INR/kg)", dateRange: span(rows), ...boxStats(rows.map((r) => r.v)) }; });
  } else {
    const rows = fetch(market);
    const by = new Map<string, typeof rows>();
    for (const r of rows) { const y = r.date.slice(0, 4); (by.get(y) ?? by.set(y, []).get(y)!).push(r); }
    groups = [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([y, rs]) => {
      const months = [...new Set(rs.map((r) => Number(r.date.slice(5, 7))))];
      return { key: y, label: y, partial: months.length < 12, coverage: rangeLabel(months), dateRange: span(rs), ...boxStats(rs.map((r) => r.v)) };
    });
  }
  return {
    commodity, group, market: group === "year" ? market : null, filters: f, multiplier: 1.5, units: "INR/kg (wholesale converted from INR/quintal ÷ 100)",
    quantileMethod: "Linear interpolation between order statistics (same as the Statistical Analysis tables).",
    whiskerRule: "Whiskers reach the most extreme observation within 1.5 × IQR of the box; points beyond are outliers.",
    groups,
  };
}

// ------------------------------------------------------- 3. seasonal by year
export function seasonalByYear(db: DatabaseSync, commodity: string | undefined, f: Filters, market: Market) {
  const w = where(f, commodity);
  const rows = all<{ y: string; m: number; mean: number; n: number }>(db,
    `SELECT substr(date,1,4) y, CAST(substr(date,6,2) AS INTEGER) m, AVG(price_inr_per_kg) mean, COUNT(price_inr_per_kg) n
     FROM ${TABLE[market]} WHERE price_inr_per_kg IS NOT NULL${w.sql} GROUP BY y, m ORDER BY y, m`, w.params);
  const overall = all<{ m: number; mean: number; n: number }>(db,
    `SELECT CAST(substr(date,6,2) AS INTEGER) m, AVG(price_inr_per_kg) mean, COUNT(price_inr_per_kg) n FROM ${TABLE[market]} WHERE price_inr_per_kg IS NOT NULL${w.sql} GROUP BY m ORDER BY m`, w.params);
  const years = [...new Set(rows.map((r) => r.y))].sort();
  const series = years.map((y) => {
    const mine = rows.filter((r) => r.y === y);
    const months = Array.from({ length: 12 }, (_, i) => mine.find((r) => r.m === i + 1));
    const present = mine.map((r) => r.m);
    const yearMean = mean(mine.map((r) => r.mean)); // mean of the available monthly means
    return {
      year: y, monthsCovered: present.length, partial: present.length < 12, coverage: rangeLabel(present),
      n: mine.reduce((a, r) => a + r.n, 0),
      means: months.map((c) => (c ? c.mean : null)),      // null = no valid observation (never 0, never interpolated)
      counts: months.map((c) => (c ? c.n : 0)),
      index: months.map((c) => (c && yearMean ? (c.mean / yearMean) * 100 : null)),
    };
  });
  // months with no data between the first and last month that has data (true gaps), per year
  const all_ym = rows.map((r) => `${r.y}-${String(r.m).padStart(2, "0")}`);
  const first = all_ym[0], last = all_ym[all_ym.length - 1];
  const gaps: string[] = [];
  if (first) {
    let [y, m] = first.split("-").map(Number); const [ey, em] = last.split("-").map(Number);
    while (y < ey || (y === ey && m <= em)) { const k = `${y}-${String(m).padStart(2, "0")}`; if (!all_ym.includes(k)) gaps.push(k); if (++m > 12) { m = 1; y++; } }
  }
  return {
    commodity: commodity ?? "All commodities (unweighted average)", market, filters: f, units: "INR/kg",
    months: MONTH_NAMES, years: series, overall: MONTH_NAMES.map((name, i) => { const o = overall.find((x) => x.m === i + 1); return { month: name, mean: o?.mean ?? null, n: o?.n ?? 0 }; }),
    n: rows.reduce((a, r) => a + r.n, 0), dateRange: { from: first ?? null, to: last ?? null },
    gapMonths: gaps,
    indexNote: "Index = month mean ÷ the year's own mean of available monthly means × 100. It removes the year-to-year price level so the within-year pattern can be compared.",
  };
}

// ---------------------------------------------------------- 4. year-on-year
export function yearOnYear(db: DatabaseSync, commodity: string, f: Filters) {
  const w = where(f, commodity);
  const per: Record<Market, { date: string; v: number }[]> = { retail: [], wholesale: [] };
  for (const m of MARKETS) per[m] = all<{ date: string; v: number }>(db, `SELECT date, price_inr_per_kg v FROM ${TABLE[m]} WHERE price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`, w.params);
  const yrs = [...per.retail, ...per.wholesale].map((r) => Number(r.date.slice(0, 4)));
  const y0 = yrs.length ? Math.min(...yrs) : 0, y1 = yrs.length ? Math.max(...yrs) : -1;
  const build = (m: Market) => {
    const byYear = new Map<number, { date: string; v: number }[]>();
    for (const r of per[m]) { const y = Number(r.date.slice(0, 4)); (byYear.get(y) ?? byYear.set(y, []).get(y)!).push(r); }
    const out: any[] = [];
    for (let y = y0; y <= y1; y++) {
      const rs = byYear.get(y) ?? [];
      const months = [...new Set(rs.map((r) => Number(r.date.slice(5, 7))))].sort((a, b) => a - b);
      const avg = mean(rs.map((r) => r.v));
      const prevRs = byYear.get(y - 1) ?? [];
      const prevAvg = mean(prevRs.map((r) => r.v));
      let reason: string | null = null;
      if (!rs.length) reason = `No valid ${m} data in ${y}.`;
      else if (y === y0) reason = "First year in the selection: no prior year to compare with.";
      else if (!prevRs.length) reason = `No valid ${m} data in ${y - 1}, so no change can be calculated.`;
      else if (prevAvg === 0) reason = `The ${y - 1} average is zero, so a percentage change is undefined.`;
      const yoy = reason ? null : pctChange(avg, prevAvg);
      // like-for-like: only the calendar months that have valid data in BOTH years
      let lfl: any = { pct: null, commonMonths: [] as number[], label: null, currentMean: null, priorMean: null, nCurrent: 0, nPrior: 0 };
      if (rs.length && prevRs.length) {
        const prevMonths = new Set(prevRs.map((r) => Number(r.date.slice(5, 7))));
        const common = months.filter((mm) => prevMonths.has(mm));
        if (common.length) {
          const cur = rs.filter((r) => common.includes(Number(r.date.slice(5, 7)))).map((r) => r.v);
          const pri = prevRs.filter((r) => common.includes(Number(r.date.slice(5, 7)))).map((r) => r.v);
          lfl = { pct: pctChange(mean(cur), mean(pri)), commonMonths: common, label: rangeLabel(common), currentMean: mean(cur), priorMean: mean(pri), nCurrent: cur.length, nPrior: pri.length };
        }
      }
      out.push({ year: y, n: rs.length, mean: avg, monthsCovered: months.length, partial: months.length > 0 && months.length < 12, coverage: rs.length ? rangeLabel(months) : null,
        yoyPct: yoy, yoyReason: reason, likeForLike: lfl });
    }
    return out;
  };
  return {
    commodity, filters: f, units: "INR/kg (wholesale converted from INR/quintal ÷ 100)",
    method: "YoY % = (annual average − prior-year annual average) ÷ prior-year annual average × 100, using the arithmetic mean of all valid observations in each calendar year.",
    likeForLikeMethod: "Like-for-like repeats the comparison using only calendar months that have valid data in both years, so partial years and missing months do not distort the result.",
    retail: build("retail"), wholesale: build("wholesale"),
  };
}

// ------------------------------------------------- 5. retail–wholesale gap trend
export function gapTrend(db: DatabaseSync, commodity: string | undefined, f: Filters) {
  const w = where(f, commodity);
  const pairs = all<any>(db,
    `SELECT substr(date,1,7) ym, COUNT(*) n, AVG(price_inr_per_kg_retail) r, AVG(price_inr_per_kg_wholesale) wh,
            AVG(price_inr_per_kg_retail - price_inr_per_kg_wholesale) gap,
            AVG((price_inr_per_kg_retail - price_inr_per_kg_wholesale) / price_inr_per_kg_wholesale * 100) gap_pct
     FROM matched_comparison WHERE price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL${w.sql} GROUP BY ym`, w.params);
  const valid = (m: Market) => all<{ ym: string; n: number }>(db, `SELECT substr(date,1,7) ym, COUNT(price_inr_per_kg) n FROM ${TABLE[m]} WHERE 1=1${w.sql} GROUP BY ym`, w.params);
  const vr = valid("retail"), vw = valid("wholesale");
  const months = [...new Set([...pairs.map((p) => p.ym), ...vr.filter((x) => x.n).map((x) => x.ym), ...vw.filter((x) => x.n).map((x) => x.ym)])].sort();
  const points = months.map((ym) => {
    const p = pairs.find((x) => x.ym === ym);
    const r = vr.find((x) => x.ym === ym)?.n ?? 0, wv = vw.find((x) => x.ym === ym)?.n ?? 0, m = p?.n ?? 0;
    return {
      month: ym, matched: m, retail: p?.r ?? null, wholesale: p?.wh ?? null, gap: p?.gap ?? null, gapPct: p?.gap_pct ?? null,
      retailValid: r, wholesaleValid: wv, unmatchedRetail: Math.max(0, r - m), unmatchedWholesale: Math.max(0, wv - m),
    };
  });
  const totals = points.reduce((a, p) => ({ retailValid: a.retailValid + p.retailValid, wholesaleValid: a.wholesaleValid + p.wholesaleValid, matched: a.matched + p.matched }), { retailValid: 0, wholesaleValid: 0, matched: 0 });
  const overallGap = one<{ gap: number | null; pct: number | null }>(db,
    `SELECT AVG(price_inr_per_kg_retail - price_inr_per_kg_wholesale) gap, AVG((price_inr_per_kg_retail - price_inr_per_kg_wholesale) / price_inr_per_kg_wholesale * 100) pct
     FROM matched_comparison WHERE price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL${w.sql}`, w.params);
  const noPairs = points.filter((p) => p.matched === 0).map((p) => p.month);
  return {
    commodity: commodity ?? "All commodities (unweighted average of matched pairs)", filters: f, units: "INR/kg (wholesale converted from INR/quintal ÷ 100)",
    method: "Each month: mean retail price, mean wholesale price and mean (retail − wholesale) over the matched dates only (exact date + commodity, both prices valid). Because both means use the same dates, the monthly gap equals the difference of the plotted lines.",
    points, totals: { ...totals, unmatchedRetail: Math.max(0, totals.retailValid - totals.matched), unmatchedWholesale: Math.max(0, totals.wholesaleValid - totals.matched) },
    overallGap: { inrPerKg: overallGap.gap, percentOfWholesale: overallGap.pct },
    monthsWithoutMatchedPairs: noPairs,
    dateRange: { from: months[0] ?? null, to: months[months.length - 1] ?? null },
    disclosure: "Valid observations that have no matching valid observation in the other series on the same date (other series missing, date not recorded, or duplicate key excluded from pairing) are counted but not used in the paired means or the gap. Nothing is estimated or filled in.",
  };
}
