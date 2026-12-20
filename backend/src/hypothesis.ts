import type { DatabaseSync } from "node:sqlite";
import type { Filters } from "./validate.ts";
import { HttpError } from "./validate.ts";

const T: Record<"retail" | "wholesale", string> = { retail: "retail_prices", wholesale: "wholesale_prices" };
const SEASONS = ["Winter", "Summer", "Monsoon", "Post-monsoon"] as const;
type Season = typeof SEASONS[number];

function logGamma(z: number): number {
  const p = [676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406, 12.507343278686905, -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < p.length; i++) x += p[i] / (z + i + 1);
  const t = z + p.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
function betaFraction(a: number, b: number, x: number): number {
  const max = 200, eps = 3e-14, tiny = 1e-300;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= max; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c; h *= delta;
    if (Math.abs(delta - 1) < eps) break;
  }
  return h;
}
function regularizedBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log1p(-x));
  if (x < (a + 1) / (a + b + 2)) return bt * betaFraction(a, b, x) / a;
  return 1 - bt * betaFraction(b, a, 1 - x) / b;
}
function tTwoSidedP(t: number, df: number): number {
  return Math.max(Number.MIN_VALUE, regularizedBeta(df / (df + t * t), df / 2, 0.5));
}
function fRightTailP(f: number, df1: number, df2: number): number {
  return Math.max(Number.MIN_VALUE, regularizedBeta(df2 / (df2 + df1 * f), df2 / 2, df1 / 2));
}
function avg(a: number[]) { return a.reduce((s, x) => s + x, 0) / a.length; }
function variance(a: number[]) { const m = avg(a); return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1); }
function quantileSorted(a: number[], p: number) {
  const pos = (a.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}
function seasonFor(date: string): Season {
  const m = Number(date.slice(5, 7));
  if (m === 12 || m <= 2) return "Winter";
  if (m <= 5) return "Summer";
  if (m <= 9) return "Monsoon";
  return "Post-monsoon";
}
function filtersSql(f: Filters, alias = ""): { sql: string; params: (string)[] } {
  const a = alias ? alias + "." : ""; const parts: string[] = []; const params: string[] = [];
  if (f.from) { parts.push(`${a}date >= ?`); params.push(f.from); }
  if (f.to) { parts.push(`${a}date <= ?`); params.push(f.to); }
  return { sql: parts.length ? " AND " + parts.join(" AND ") : "", params };
}

export function pairedTTest(db: DatabaseSync, commodity: string, f: Filters) {
  const w = filtersSql(f, "m");
  const rows = db.prepare(`SELECT m.date, m.price_inr_per_kg_retail AS retail, m.price_inr_per_kg_wholesale AS wholesale
    FROM matched_comparison m WHERE m.commodity = ? AND m.price_inr_per_kg_retail IS NOT NULL AND m.price_inr_per_kg_wholesale IS NOT NULL${w.sql} ORDER BY m.date`).all(commodity, ...w.params) as { date: string; retail: number; wholesale: number }[];
  const diffs = rows.map(r => r.retail - r.wholesale);
  const n = diffs.length;
  if (n < 2) throw new HttpError(422, `Paired t-test needs at least 2 complete matched dates; found ${n}.`);
  const meanDifference = avg(diffs), sd = Math.sqrt(variance(diffs)), se = sd / Math.sqrt(n), df = n - 1;
  if (!Number.isFinite(se) || se === 0) {
    return { test: "Paired t-test", commodity, n, df, meanDifference, standardDeviation: sd, standardError: se, tStatistic: null, pValue: null, confidenceInterval95: [meanDifference, meanDifference], alpha: 0.05, significant: null, decision: "All paired differences are identical; the t statistic is undefined (zero standard error).", nullHypothesis: "Mean paired difference (retail − wholesale) = 0", alternativeHypothesis: "Mean paired difference ≠ 0", interpretation: "The paired differences have zero variation, so a conventional paired t statistic cannot be calculated. Review the observed constant gap." };
  }
  const t = meanDifference / se, p = tTwoSidedP(t, df);
  // 95% CI uses a numerically inverted Student-t CDF.
  let lo = 0, hi = 20;
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (tTwoSidedP(mid, df) > 0.05) lo = mid; else hi = mid; }
  const critical = (lo + hi) / 2, margin = critical * se;
  const significant = p < 0.05;
  return { test: "Paired t-test", commodity, n, df, meanDifference, standardDeviation: sd, standardError: se, tStatistic: t, pValue: p, confidenceInterval95: [meanDifference - margin, meanDifference + margin], alpha: 0.05, significant,
    decision: significant ? "Reject H₀: the mean paired retail–wholesale price difference is statistically significant at α = 0.05." : "Fail to reject H₀: insufficient evidence of a non-zero mean paired price difference at α = 0.05.",
    nullHypothesis: "Mean paired difference (retail − wholesale) = 0", alternativeHypothesis: "Mean paired difference ≠ 0",
    interpretation: `Across ${n.toLocaleString("en-IN")} matched dates, retail prices were ${meanDifference >= 0 ? "higher" : "lower"} than wholesale prices by an average of ₹${Math.abs(meanDifference).toFixed(2)}/kg. ${significant ? "The difference is statistically significant." : "The result is not statistically significant."}`,
    assumptionNote: "Pairs are matched by commodity and date. The paired t-test assumes independent pairs and an approximately normal distribution of paired differences (or a sufficiently large sample). Daily observations may be serially correlated, so the reported p-value can be optimistic; interpret it as a conventional test, not a time-series-adjusted result." };
}

export function seasonalAnova(db: DatabaseSync, commodity: string, f: Filters, market: "retail" | "wholesale") {
  const w = filtersSql(f);
  const rows = db.prepare(`SELECT date, price_inr_per_kg AS price FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`).all(commodity, ...w.params) as { date: string; price: number }[];
  const grouped = new Map<Season, number[]>(SEASONS.map(s => [s, []]));
  for (const r of rows) grouped.get(seasonFor(r.date))!.push(r.price);
  const groups = SEASONS.map(season => ({ season, values: grouped.get(season)! })).filter(g => g.values.length > 0);
  if (groups.length < 2 || groups.some(g => g.values.length < 2)) throw new HttpError(422, "One-way ANOVA needs at least two seasons with at least two valid observations each in the selected date range.");
  const all = groups.flatMap(g => g.values), grand = avg(all), k = groups.length, n = all.length;
  const ssBetween = groups.reduce((s, g) => s + g.values.length * (avg(g.values) - grand) ** 2, 0);
  const ssWithin = groups.reduce((s, g) => { const m = avg(g.values); return s + g.values.reduce((v, x) => v + (x - m) ** 2, 0); }, 0);
  const dfBetween = k - 1, dfWithin = n - k, msBetween = ssBetween / dfBetween, msWithin = ssWithin / dfWithin;
  const fStat = msWithin === 0 ? null : msBetween / msWithin;
  const p = fStat === null ? null : fRightTailP(fStat, dfBetween, dfWithin);
  const significant = p === null ? null : p < 0.05;
  const etaSquared = (ssBetween + ssWithin) > 0 ? ssBetween / (ssBetween + ssWithin) : 0;
  return { test: "One-way ANOVA", commodity, market, n, groups: groups.map(g => ({ season: g.season, observations: g.values.length, mean: avg(g.values), standardDeviation: g.values.length > 1 ? Math.sqrt(variance(g.values)) : null, median: quantileSorted([...g.values].sort((a,b)=>a-b), 0.5) })),
    k, grandMean: grand, ssBetween, ssWithin, dfBetween, dfWithin, msBetween, msWithin, fStatistic: fStat, pValue: p, etaSquared, alpha: 0.05, significant,
    nullHypothesis: "All seasonal mean prices are equal.", alternativeHypothesis: "At least one seasonal mean price differs.",
    decision: significant === null ? "F statistic is undefined because within-season variation is zero." : significant ? "Reject H₀: at least one seasonal mean differs at α = 0.05." : "Fail to reject H₀: insufficient evidence that seasonal mean prices differ at α = 0.05.",
    interpretation: significant === null ? "The test could not be evaluated because within-season variation is zero." : significant ? `There is statistically significant evidence that the mean ${market} price for ${commodity} differs across seasons. ANOVA does not identify which seasons differ; a post-hoc test is needed for pairwise comparisons.` : `The data do not provide sufficient evidence that mean ${market} prices for ${commodity} differ across seasons.`,
    assumptionNote: "This is a conventional one-way ANOVA over daily observations grouped by season (Winter: Dec–Feb; Summer: Mar–May; Monsoon: Jun–Sep; Post-monsoon: Oct–Nov). It assumes independent observations, approximately normal residuals and similar group variances. Daily prices can be autocorrelated and seasonal groups pool multiple years; use a time-series/mixed-effects model for stronger inference. A significant result means at least one mean differs, not that every season differs." };
}

// ---------------------------------------------------------------------------
// Two-sample (Welch) t-test and chi-square test of independence
// ---------------------------------------------------------------------------

/** Regularized incomplete gamma: returns { p: P(a,x), q: Q(a,x) = 1 - P } with the upper tail computed directly for accuracy. */
function gammaPQ(a: number, x: number): { p: number; q: number } {
  if (x <= 0) return { p: 0, q: 1 };
  const gln = logGamma(a);
  if (x < a + 1) {
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 0; n < 1000; n++) { ap += 1; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; }
    const p = sum * Math.exp(-x + a * Math.log(x) - gln);
    return { p, q: 1 - p };
  }
  const tiny = 1e-300;
  let b = x + 1 - a, c = 1 / tiny, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a); b += 2;
    d = an * d + b; if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  const q = Math.exp(-x + a * Math.log(x) - gln) * h;
  return { p: 1 - q, q };
}
function chiSqRightTailP(x: number, df: number): number {
  return Math.min(1, Math.max(Number.MIN_VALUE, gammaPQ(df / 2, x / 2).q));
}
function tCritical(df: number, alpha = 0.05): number {
  let lo = 0, hi = 50;
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (tTwoSidedP(mid, df) > alpha) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

export function availableYears(db: DatabaseSync, commodity: string, market: "retail" | "wholesale"): number[] {
  const rows = db.prepare(`SELECT DISTINCT substr(date,1,4) AS y FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL ORDER BY y`).all(commodity) as { y: string }[];
  return rows.map(r => Number(r.y));
}

export function twoSampleTTest(db: DatabaseSync, commodity: string, market: "retail" | "wholesale", yearA: number, yearB: number) {
  if (!Number.isInteger(yearA) || !Number.isInteger(yearB)) throw new HttpError(400, "yearA and yearB must be whole calendar years, e.g. 2019 and 2023.");
  if (yearA === yearB) throw new HttpError(400, "Choose two different years to compare.");
  const get = (y: number) => (db.prepare(`SELECT price_inr_per_kg AS price FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL AND date >= ? AND date <= ?`)
    .all(commodity, `${y}-01-01`, `${y}-12-31`) as { price: number }[]).map(r => r.price);
  const a = get(yearA), b = get(yearB);
  if (a.length < 2 || b.length < 2) throw new HttpError(422, `Two-sample t-test needs at least 2 valid observations in each year; found ${a.length} (${yearA}) and ${b.length} (${yearB}).`);
  const mA = avg(a), mB = avg(b), vA = variance(a), vB = variance(b), nA = a.length, nB = b.length;
  const seA = vA / nA, seB = vB / nB, se = Math.sqrt(seA + seB), diff = mB - mA;
  const base = { test: "Two-sample (Welch) t-test", commodity, market, yearA, yearB, alpha: 0.05,
    groups: [{ year: yearA, observations: nA, mean: mA, standardDeviation: Math.sqrt(vA) }, { year: yearB, observations: nB, mean: mB, standardDeviation: Math.sqrt(vB) }],
    meanDifference: diff, nullHypothesis: `Mean ${market} price in ${yearA} = mean ${market} price in ${yearB}`, alternativeHypothesis: `Mean ${market} prices in ${yearA} and ${yearB} are different` };
  if (!Number.isFinite(se) || se === 0) return { ...base, df: null, standardError: se, tStatistic: null, pValue: null, confidenceInterval95: null, cohensD: null, significant: null, decision: "Both samples have zero variation; the t statistic is undefined.", interpretation: "The test could not be evaluated because there is no variation within the two samples." };
  const df = (seA + seB) ** 2 / (seA ** 2 / (nA - 1) + seB ** 2 / (nB - 1));
  const t = diff / se, p = tTwoSidedP(t, df), crit = tCritical(df), significant = p < 0.05;
  const pooledSd = Math.sqrt(((nA - 1) * vA + (nB - 1) * vB) / (nA + nB - 2));
  const d = pooledSd > 0 ? diff / pooledSd : null;
  return { ...base, df, standardError: se, tStatistic: t, pValue: p, confidenceInterval95: [diff - crit * se, diff + crit * se], cohensD: d, significant,
    decision: significant ? "Reject H₀: the mean prices of the two years differ significantly at α = 0.05." : "Fail to reject H₀: insufficient evidence that the two yearly mean prices differ at α = 0.05.",
    interpretation: `The mean ${market} price of ${commodity} was ₹${mA.toFixed(2)}/kg in ${yearA} (n = ${nA.toLocaleString("en-IN")}) and ₹${mB.toFixed(2)}/kg in ${yearB} (n = ${nB.toLocaleString("en-IN")}), a change of ${diff >= 0 ? "+" : "−"}₹${Math.abs(diff).toFixed(2)}/kg. ${significant ? "This difference is statistically significant." : "This difference is not statistically significant."}`,
    assumptionNote: "Welch's t-test does not assume equal variances, but it does assume independent observations and roughly normal data (or large samples). Daily prices within a year are autocorrelated, so the p-value is optimistic; Cohen's d (about 0.2 small, 0.5 medium, 0.8 large) is shown to indicate practical size." };
}

const BANDS = ["Low", "Medium", "High"] as const;

export function chiSquareIndependence(db: DatabaseSync, commodity: string, f: Filters, market: "retail" | "wholesale", by: "season" | "year") {
  if (by !== "season" && by !== "year") throw new HttpError(400, "Invalid 'by': use 'season' or 'year'.");
  const w = filtersSql(f);
  const rows = db.prepare(`SELECT date, price_inr_per_kg AS price FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`).all(commodity, ...w.params) as { date: string; price: number }[];
  if (rows.length < 30) throw new HttpError(422, `Chi-square test needs at least 30 valid observations; found ${rows.length}.`);
  const sorted = rows.map(r => r.price).sort((a, b) => a - b);
  const q1 = quantileSorted(sorted, 1 / 3), q2 = quantileSorted(sorted, 2 / 3);
  if (q1 === q2) throw new HttpError(422, "Prices show too little variation to form Low/Medium/High price bands in this range.");
  const band = (p: number) => (p <= q1 ? 0 : p <= q2 ? 1 : 2);
  const label = (d: string): string => (by === "season" ? seasonFor(d) : d.slice(0, 4));
  const rowKeys = by === "season" ? [...SEASONS] as string[] : [...new Set(rows.map(r => r.date.slice(0, 4)))].sort();
  const counts = new Map<string, number[]>(rowKeys.map(k => [k, [0, 0, 0]]));
  for (const r of rows) counts.get(label(r.date))![band(r.price)]++;
  const used = rowKeys.filter(k => counts.get(k)!.reduce((s, x) => s + x, 0) > 0);
  if (used.length < 2) throw new HttpError(422, "Chi-square test needs observations in at least two categories.");
  const N = rows.length;
  const rowTot = used.map(k => counts.get(k)!.reduce((s, x) => s + x, 0));
  const colTot = [0, 1, 2].map(j => used.reduce((s, k) => s + counts.get(k)![j], 0));
  let chi = 0, minExp = Infinity, lowCells = 0;
  const table = used.map((k, i) => {
    const observed = counts.get(k)!;
    const expected = [0, 1, 2].map(j => rowTot[i] * colTot[j] / N);
    const residuals = [0, 1, 2].map(j => {
      const e = expected[j]; chi += (observed[j] - e) ** 2 / e; minExp = Math.min(minExp, e); if (e < 5) lowCells++;
      return (observed[j] - e) / Math.sqrt(e * (1 - rowTot[i] / N) * (1 - colTot[j] / N));
    });
    return { category: k, observed, expected, residuals, total: rowTot[i] };
  });
  const r = used.length, c = 3, df = (r - 1) * (c - 1), p = chiSqRightTailP(chi, df), significant = p < 0.05;
  const cramersV = Math.sqrt(chi / (N * Math.min(r - 1, c - 1)));
  const strength = cramersV < 0.1 ? "negligible" : cramersV < 0.3 ? "weak" : cramersV < 0.5 ? "moderate" : "strong";
  const what = by === "season" ? "season" : "calendar year";
  return { test: "Chi-square test of independence", commodity, market, by, n: N, rows: r, columns: c, bandLabels: BANDS, bandCutoffs: { lowUpTo: q1, mediumUpTo: q2 }, columnTotals: colTot, table,
    chiSquare: chi, df, pValue: p, cramersV, effectStrength: strength, minExpected: minExp, cellsBelowFive: lowCells, assumptionMet: lowCells === 0, alpha: 0.05, significant,
    nullHypothesis: `Price level (Low / Medium / High) is independent of ${what}.`, alternativeHypothesis: `Price level is associated with ${what}.`,
    decision: significant ? "Reject H₀: price level and " + what + " are statistically associated at α = 0.05." : "Fail to reject H₀: insufficient evidence of an association between price level and " + what + " at α = 0.05.",
    interpretation: `Each of the ${N.toLocaleString("en-IN")} ${market} observations of ${commodity} was classified as Low (≤ ₹${q1.toFixed(2)}/kg), Medium (≤ ₹${q2.toFixed(2)}/kg) or High (above that) using the tercile cut-offs of the selected range. χ² = ${chi.toFixed(2)} with ${df} degrees of freedom. ${significant ? `The association with ${what} is statistically significant; Cramér's V = ${cramersV.toFixed(3)} indicates a ${strength} association.` : `No statistically significant association with ${what} was found.`}`,
    assumptionNote: "Chi-square assumes independent observations and expected counts of at least 5 in every cell (checked above). Daily prices are serially correlated, so the effective sample size is smaller than n and the p-value is optimistic; rely on Cramér's V (0.1 weak, 0.3 moderate, 0.5 strong) for practical size. Price bands are derived from the data (terciles), so each band holds about one third of observations by construction. Standardized residuals beyond ±2 mark cells that depart most from independence." };
}

// ---------------------------------------------------------------------------
// 4. Wilcoxon Signed-Rank Test (Pre-COVID vs Post-COVID paired comparison)
// ---------------------------------------------------------------------------

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
] as const;

function medianOf(vals: number[]): number {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  return quantileSorted(s, 0.5);
}

export interface WilcoxonPairRow {
  index: number;
  label: string;
  prePrice: number;
  postPrice: number;
  diff: number;
  absDiff: number;
  rank: number | null;
  signedRank: number | null;
  direction: "increase" | "decrease" | "unchanged";
}

export function wilcoxonSignedRankTest(
  db: DatabaseSync,
  commodity: string,
  market: "retail" | "wholesale" = "retail",
  matching: "calendar_month" | "sequential" = "calendar_month",
  preFrom = "2019-01-01",
  preTo = "2020-02-29",
  postFrom = "2020-03-01",
  postTo = "2021-12-31"
) {
  if (matching !== "calendar_month" && matching !== "sequential") {
    throw new HttpError(400, "Invalid matching mode: use 'calendar_month' or 'sequential'.");
  }
  if (preFrom >= preTo) throw new HttpError(400, "Pre-COVID start date must be before end date.");
  if (postFrom >= postTo) throw new HttpError(400, "Post-COVID start date must be before end date.");
  if (preTo > postFrom) throw new HttpError(400, "Pre-COVID period must not overlap with Post-COVID period.");

  const pairs: WilcoxonPairRow[] = [];
  const preObsCount = (db.prepare(`SELECT COUNT(*) n FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`).get(commodity, preFrom, preTo) as any).n as number;
  const postObsCount = (db.prepare(`SELECT COUNT(*) n FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`).get(commodity, postFrom, postTo) as any).n as number;

  if (preObsCount === 0 || postObsCount === 0) {
    throw new HttpError(422, `Wilcoxon test needs observations in both periods; found ${preObsCount} Pre-COVID and ${postObsCount} Post-COVID for ${commodity}.`);
  }

  if (matching === "calendar_month") {
    // 12 calendar months: match January Pre vs January Post, February Pre vs February Post, etc.
    for (let m = 1; m <= 12; m++) {
      const mm = m.toString().padStart(2, "0");
      const preRows = (db.prepare(`SELECT price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND substr(date,6,2) = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`)
        .all(commodity, mm, preFrom, preTo) as { p: number }[]).map(r => r.p);
      const postRows = (db.prepare(`SELECT price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND substr(date,6,2) = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`)
        .all(commodity, mm, postFrom, postTo) as { p: number }[]).map(r => r.p);

      if (preRows.length > 0 && postRows.length > 0) {
        const prePrice = medianOf(preRows);
        const postPrice = medianOf(postRows);
        const diff = postPrice - prePrice;
        pairs.push({
          index: m,
          label: MONTH_NAMES[m - 1],
          prePrice,
          postPrice,
          diff,
          absDiff: Math.abs(diff),
          rank: null,
          signedRank: null,
          direction: Math.abs(diff) < 1e-6 ? "unchanged" : diff > 0 ? "increase" : "decrease",
        });
      }
    }
  } else {
    // Sequential matching: month-by-month matching across equal-length horizons
    const preMonths = db.prepare(`SELECT substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL ORDER BY date`)
      .all(commodity, preFrom, preTo) as { ym: string; p: number }[];
    const postMonths = db.prepare(`SELECT substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL ORDER BY date`)
      .all(commodity, postFrom, postTo) as { ym: string; p: number }[];

    const groupYm = (rows: { ym: string; p: number }[]) => {
      const map = new Map<string, number[]>();
      for (const r of rows) {
        if (!map.has(r.ym)) map.set(r.ym, []);
        map.get(r.ym)!.push(r.p);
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
      pairs.push({
        index: k + 1,
        label: `Month ${k + 1} (${preList[k].ym} vs ${postList[k].ym})`,
        prePrice,
        postPrice,
        diff,
        absDiff: Math.abs(diff),
        rank: null,
        signedRank: null,
        direction: Math.abs(diff) < 1e-6 ? "unchanged" : diff > 0 ? "increase" : "decrease",
      });
    }
  }

  const nPairs = pairs.length;
  if (nPairs < 3) {
    throw new HttpError(422, `Wilcoxon signed-rank test requires at least 3 matched monthly observations; found ${nPairs}.`);
  }

  // Filter out zero differences (ties with 0)
  const nonZero = pairs.filter(p => p.direction !== "unchanged");
  const Nr = nonZero.length;
  const nZero = nPairs - Nr;
  const nPositive = pairs.filter(p => p.direction === "increase").length;
  const nNegative = pairs.filter(p => p.direction === "decrease").length;

  if (Nr < 3) {
    throw new HttpError(422, `Wilcoxon signed-rank test requires at least 3 non-zero paired differences; found ${Nr} (all or nearly all differences are zero).`);
  }

  // Sort non-zero differences by absolute difference in ascending order
  nonZero.sort((a, b) => a.absDiff - b.absDiff);

  // Assign average ranks to ties
  let i = 0;
  const tieCounts: number[] = [];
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

  // Sum of positive and negative ranks
  let wPlus = 0, wMinus = 0;
  for (const item of nonZero) {
    if (item.diff > 0) wPlus += item.rank!;
    else wMinus += item.rank!;
  }
  const wStatistic = Math.min(wPlus, wMinus);
  const expectedW = (Nr * (Nr + 1)) / 4;

  // Variance with tie correction
  const tieSum = tieCounts.reduce((s, t) => s + (t ** 3 - t), 0);
  const varW = (Nr * (Nr + 1) * (2 * Nr + 1) - 0.5 * tieSum) / 24;
  const standardDeviationW = Math.sqrt(varW);

  // Continuity-corrected z-score
  const diffFromMean = Math.abs(wPlus - expectedW);
  const zStatistic = standardDeviationW > 0
    ? (Math.max(0, diffFromMean - 0.5) / standardDeviationW) * (wPlus >= expectedW ? 1 : -1)
    : 0;

  // Two-sided p-value: Z^2 follows chi-square with 1 degree of freedom
  const pValue = chiSqRightTailP(zStatistic ** 2, 1);
  const significant = pValue < 0.05;

  // Matched-pairs rank-biserial correlation: r_rb = (W+ - W-) / (W+ + W-)
  const rankBiserialCorrelation = (wPlus + wMinus) > 0 ? (wPlus - wMinus) / (wPlus + wMinus) : 0;
  const absR = Math.abs(rankBiserialCorrelation);
  const effectStrength = absR < 0.1 ? "negligible" : absR < 0.3 ? "small" : absR < 0.5 ? "moderate" : "large";

  // Hodges-Lehmann pseudomedian estimator: median of all pairwise Walsh averages
  const walshAverages: number[] = [];
  for (let a = 0; a < Nr; a++) {
    for (let b = a; b < Nr; b++) {
      walshAverages.push((nonZero[a].diff + nonZero[b].diff) / 2);
    }
  }
  const hodgesLehmannEstimate = medianOf(walshAverages);
  const medianDiff = medianOf(pairs.map(p => p.diff));
  const meanDiff = avg(pairs.map(p => p.diff));

  const nullHypothesis = "Median paired price difference between Pre-COVID and Post-COVID periods is zero (D̃ = 0).";
  const alternativeHypothesis = "Median paired price difference between Pre-COVID and Post-COVID periods is not zero (D̃ ≠ 0).";

  const decision = significant
    ? "Reject H₀: the median paired price difference between the Pre-COVID and Post-COVID periods differs significantly from zero at α = 0.05."
    : "Fail to reject H₀: insufficient evidence of a non-zero median price difference between Pre-COVID and Post-COVID periods at α = 0.05.";

  const directionWord = medianDiff > 0 ? "higher" : medianDiff < 0 ? "lower" : "unchanged";
  const interpretation = `Across ${nPairs} matched monthly observations for ${commodity} (${market}), prices were ${directionWord} after COVID-19 in ${nPositive} of ${nPairs} matched months (median difference: ${medianDiff >= 0 ? "+" : "−"}₹${Math.abs(medianDiff).toFixed(2)}/kg; Hodges-Lehmann location shift: ${hodgesLehmannEstimate >= 0 ? "+" : "−"}₹${Math.abs(hodgesLehmannEstimate).toFixed(2)}/kg). Wilcoxon W = ${wStatistic.toFixed(1)} (W⁺ = ${wPlus.toFixed(1)}, W⁻ = ${wMinus.toFixed(1)}, z = ${zStatistic.toFixed(3)}, p = ${pValue < 0.0001 ? "< 0.0001" : pValue.toFixed(4)}). ${significant ? `The price change after COVID-19 is statistically significant (rank-biserial r = ${rankBiserialCorrelation.toFixed(3)}, indicating a ${effectStrength} effect).` : "The observed difference between the two periods is not statistically significant at α = 0.05."}`;

  const assumptionNote = "The Wilcoxon signed-rank test is a non-parametric test for paired data that does not require normal distribution of differences. To resolve temporal autocorrelation inherent in daily food prices, observations are aggregated into matched monthly medians (calendar month matching controls for agricultural seasonality). Note that historical events during 2020–2021 include both COVID-19 supply chain disruptions and broader macroeconomic factors.";

  return {
    test: "Wilcoxon signed-rank test",
    commodity,
    market,
    matching,
    prePeriod: { from: preFrom, to: preTo, label: "Pre-COVID (Jan 2019 – Feb 2020)", observations: preObsCount },
    postPeriod: { from: postFrom, to: postTo, label: "Post-COVID (Mar 2020 – Dec 2021)", observations: postObsCount },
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
    pairs,
    nullHypothesis,
    alternativeHypothesis,
    decision,
    interpretation,
    assumptionNote,
  };
}

// ---------------------------------------------------------------------------
// 5. Kruskal-Wallis H Test (Year-wise food price comparison)
// ---------------------------------------------------------------------------

export interface KruskalGroupRow {
  year: number;
  observations: number;
  rankSum: number;
  meanRank: number;
  expectedRank: number;
  mean: number;
  median: number;
  standardDeviation: number | null;
  q1: number;
  q3: number;
  iqr: number;
  min: number;
  max: number;
}

export interface KruskalDunnPairRow {
  pair: string;
  yearA: number;
  yearB: number;
  meanRankA: number;
  meanRankB: number;
  diffMeanRank: number;
  standardError: number;
  zStatistic: number;
  pValueUnadjusted: number;
  pValueAdjusted: number;
  significant: boolean;
}

export function kruskalWallisTest(
  db: DatabaseSync,
  commodity: string,
  market: "retail" | "wholesale" = "retail",
  aggregation: "monthly_median" | "monthly_mean" | "daily" = "monthly_median",
  years?: number[]
) {
  if (!["monthly_median", "monthly_mean", "daily"].includes(aggregation)) {
    throw new HttpError(400, "Invalid aggregation: use 'monthly_median', 'monthly_mean', or 'daily'.");
  }

  const allAvailable = availableYears(db, commodity, market);
  const selectedYears = (years && years.length > 0 ? years : allAvailable).filter(y => allAvailable.includes(y)).sort();

  if (selectedYears.length < 3) {
    throw new HttpError(400, `Kruskal-Wallis H test requires at least 3 years to compare; found ${selectedYears.length}.`);
  }

  // Extract observations for each year
  interface GroupData {
    year: number;
    values: number[];
  }

  const rawGroups: GroupData[] = [];
  for (const y of selectedYears) {
    const rows = db.prepare(`SELECT date, substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL ORDER BY date`)
      .all(commodity, `${y}-01-01`, `${y}-12-31`) as { date: string; ym: string; p: number }[];

    if (rows.length === 0) continue;

    let vals: number[] = [];
    if (aggregation === "daily") {
      vals = rows.map(r => r.p);
    } else {
      const byYm = new Map<string, number[]>();
      for (const r of rows) {
        if (!byYm.has(r.ym)) byYm.set(r.ym, []);
        byYm.get(r.ym)!.push(r.p);
      }
      vals = [...byYm.values()].map(arr => (aggregation === "monthly_median" ? medianOf(arr) : avg(arr)));
    }

    if (vals.length >= 2) {
      rawGroups.push({ year: y, values: vals });
    }
  }

  const k = rawGroups.length;
  if (k < 3) {
    throw new HttpError(422, `Kruskal-Wallis H test requires at least 3 valid yearly groups with at least 2 observations each; found ${k}.`);
  }

  // Pool all observations
  interface PooledItem {
    year: number;
    groupIndex: number;
    val: number;
    rank: number;
  }

  const pooled: PooledItem[] = [];
  rawGroups.forEach((g, gi) => {
    g.values.forEach(v => pooled.push({ year: g.year, groupIndex: gi, val: v, rank: 0 }));
  });

  const N = pooled.length;
  pooled.sort((a, b) => a.val - b.val);

  // Assign average ranks to ties
  let i = 0;
  const tieCounts: number[] = [];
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

  // Compute group summary statistics
  const groups: KruskalGroupRow[] = rawGroups.map((g, gi) => {
    const ranks = pooled.filter(x => x.groupIndex === gi).map(x => x.rank);
    const rankSum = ranks.reduce((s, r) => s + r, 0);
    const n_j = g.values.length;
    const meanRank = rankSum / n_j;
    const sortedVals = [...g.values].sort((a, b) => a - b);
    const q1 = quantileSorted(sortedVals, 0.25);
    const q3 = quantileSorted(sortedVals, 0.75);
    const iqr = q3 - q1;

    return {
      year: g.year,
      observations: n_j,
      rankSum,
      meanRank,
      expectedRank,
      mean: avg(g.values),
      median: medianOf(g.values),
      standardDeviation: n_j > 1 ? Math.sqrt(variance(g.values)) : null,
      q1,
      q3,
      iqr,
      min: sortedVals[0],
      max: sortedVals[sortedVals.length - 1],
    };
  });

  // Unadjusted Kruskal-Wallis H
  const sumSq = groups.reduce((s, g) => s + (g.rankSum ** 2) / g.observations, 0);
  const hUnadjusted = (12 / (N * (N + 1))) * sumSq - 3 * (N + 1);

  // Tie correction factor: C = 1 - sum(t^3 - t) / (N^3 - N)
  const tieSum = tieCounts.reduce((s, t) => s + (t ** 3 - t), 0);
  const tieFactor = N > 1 ? 1 - tieSum / (N ** 3 - N) : 1;
  const hTieCorrected = tieFactor > 0 ? hUnadjusted / tieFactor : hUnadjusted;

  const df = k - 1;
  const pValue = chiSqRightTailP(hTieCorrected, df);
  const significant = pValue < 0.05;

  // Epsilon-squared effect size: eps^2 = (H - k + 1) / (N - k)
  const epsilonSquared = (N - k) > 0 ? Math.max(0, Math.min(1, (hTieCorrected - k + 1) / (N - k))) : 0;
  const effectStrength = epsilonSquared < 0.01 ? "negligible" : epsilonSquared < 0.06 ? "small" : epsilonSquared < 0.14 ? "moderate" : "large";

  // Dunn's post-hoc pairwise comparisons with Bonferroni correction
  const numComparisons = (k * (k - 1)) / 2;
  const pooledVar = (N * (N + 1)) / 12 - (N > 1 ? tieSum / (12 * (N - 1)) : 0);

  const pairwiseDunn: KruskalDunnPairRow[] = [];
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
        significant: pAdj < 0.05,
      });
    }
  }

  const sortedByRank = [...groups].sort((a, b) => b.meanRank - a.meanRank);
  const highestGroup = sortedByRank[0];
  const lowestGroup = sortedByRank[sortedByRank.length - 1];

  const nullHypothesis = "Price distributions are identical across all selected years.";
  const alternativeHypothesis = "At least one year has a different food price distribution.";

  const decision = significant
    ? "Reject H₀: food price distributions differ significantly across the selected years at α = 0.05."
    : "Fail to reject H₀: insufficient evidence of differing food price distributions across years at α = 0.05.";

  const aggLabel = aggregation === "monthly_median" ? "monthly medians (controlling for temporal dependence)" : aggregation === "monthly_mean" ? "monthly means" : "daily observations";
  const interpretation = `Across the ${k} years (${selectedYears.join(", ")}; total N = ${N} ${aggLabel}) for ${commodity} (${market}), Kruskal-Wallis H = ${hTieCorrected.toFixed(2)} with df = ${df} (p = ${pValue < 0.0001 ? "< 0.0001" : pValue.toFixed(4)}). ${significant ? `The difference in food price distributions across years is statistically significant (ε² = ${epsilonSquared.toFixed(3)}, indicating a ${effectStrength} effect). The highest price rank occurred in ${highestGroup.year} (mean rank ${highestGroup.meanRank.toFixed(1)}, median ₹${highestGroup.median.toFixed(2)}/kg), while the lowest occurred in ${lowestGroup.year} (mean rank ${lowestGroup.meanRank.toFixed(1)}, median ₹${lowestGroup.median.toFixed(2)}/kg). See Dunn's post-hoc comparisons below for specific year pairs that differ.` : "The data do not show statistically significant differences in price distributions across the selected years at α = 0.05."}`;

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
    assumptionNote,
  };
}

// ---------------------------------------------------------------------------
// 6. Mann-Kendall Trend Test (Non-parametric monotonic trend & Sen's slope)
// ---------------------------------------------------------------------------

export interface MannKendallPoint {
  index: number;
  ym: string;
  price: number;
  fitted: number;
}

export function mannKendallTrendTest(
  db: DatabaseSync,
  commodity: string,
  market: "retail" | "wholesale" = "retail",
  aggregation: "monthly_mean" | "monthly_median" = "monthly_mean",
  f: Filters = {}
) {
  if (aggregation !== "monthly_mean" && aggregation !== "monthly_median") {
    throw new HttpError(400, "Invalid aggregation: use 'monthly_mean' or 'monthly_median'.");
  }

  const w = filtersSql(f);
  const rows = db.prepare(`SELECT substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND price_inr_per_kg IS NOT NULL${w.sql} ORDER BY date`)
    .all(commodity, ...w.params) as { ym: string; p: number }[];

  if (rows.length === 0) {
    throw new HttpError(422, `No price records found for ${commodity} in the selected range.`);
  }

  // Group by year-month
  const byYm = new Map<string, number[]>();
  for (const r of rows) {
    if (!byYm.has(r.ym)) byYm.set(r.ym, []);
    byYm.get(r.ym)!.push(r.p);
  }

  const sortedYm = [...byYm.keys()].sort();
  const series: { index: number; ym: string; price: number }[] = sortedYm.map((ym, idx) => ({
    index: idx + 1,
    ym,
    price: aggregation === "monthly_median" ? medianOf(byYm.get(ym)!) : avg(byYm.get(ym)!),
  }));

  const n = series.length;
  if (n < 4) {
    throw new HttpError(422, `Mann-Kendall trend test requires at least 4 monthly observations; found ${n}.`);
  }

  const prices = series.map(s => s.price);

  // Kendall's S statistic: sum of signs of all pairs (x_j - x_k) for j > k
  let sStat = 0;
  for (let k = 0; k < n - 1; k++) {
    for (let j = k + 1; j < n; j++) {
      const diff = prices[j] - prices[k];
      if (diff > 1e-6) sStat += 1;
      else if (diff < -1e-6) sStat -= 1;
    }
  }

  // Tie handling: count groups of tied values
  const sortedPrices = [...prices].sort((a, b) => a - b);
  let pIdx = 0;
  let tieSum = 0;
  let tiePairs = 0;
  const tieGroups: number[] = [];

  while (pIdx < n) {
    let next = pIdx + 1;
    while (next < n && Math.abs(sortedPrices[next] - sortedPrices[pIdx]) < 1e-6) next++;
    const count = next - pIdx;
    if (count > 1) {
      tieGroups.push(count);
      tieSum += count * (count - 1) * (2 * count + 5);
      tiePairs += (count * (count - 1)) / 2;
    }
    pIdx = next;
  }

  // Variance of S with tie correction
  const varS = (n * (n - 1) * (2 * n + 5) - tieSum) / 18;
  const standardDeviationS = Math.sqrt(Math.max(1e-12, varS));

  // Continuity-corrected Z statistic
  let zStatistic = 0;
  if (sStat > 0) {
    zStatistic = (sStat - 1) / standardDeviationS;
  } else if (sStat < 0) {
    zStatistic = (sStat + 1) / standardDeviationS;
  } else {
    zStatistic = 0;
  }

  // Two-sided p-value: Z^2 follows chi-square with 1 df
  const pValue = chiSqRightTailP(zStatistic ** 2, 1);
  const significant = pValue < 0.05;

  // Kendall's Tau correlation coefficient
  const totalPairs = (n * (n - 1)) / 2;
  const denomTau = Math.sqrt(Math.max(1e-12, totalPairs * (totalPairs - tiePairs)));
  const tau = denomTau > 0 ? sStat / denomTau : 0;

  // Sen's slope estimator: median of all pairwise slopes (x_j - x_k) / (j - k)
  const pairwiseSlopes: number[] = [];
  for (let k = 0; k < n - 1; k++) {
    for (let j = k + 1; j < n; j++) {
      const slope = (prices[j] - prices[k]) / (j - k);
      pairwiseSlopes.push(slope);
    }
  }
  const sensSlopeMonthly = medianOf(pairwiseSlopes);
  const sensSlopeAnnual = sensSlopeMonthly * 12;

  // Intercept: median of (y_i - slope * i)
  const intercepts = prices.map((p, idx) => p - sensSlopeMonthly * (idx + 1));
  const intercept = medianOf(intercepts);

  // Time series points with fitted Sen's line
  const timeSeries: MannKendallPoint[] = series.map(s => ({
    index: s.index,
    ym: s.ym,
    price: s.price,
    fitted: intercept + sensSlopeMonthly * s.index,
  }));

  // Trend direction classification
  const trend: "increasing" | "decreasing" | "no_trend" = !significant
    ? "no_trend"
    : zStatistic > 0
    ? "increasing"
    : "decreasing";

  const trendLabel = trend === "increasing"
    ? "Statistically significant increasing trend"
    : trend === "decreasing"
    ? "Statistically significant decreasing trend"
    : "No statistically significant monotonic trend (stable / fluctuating)";

  const nullHypothesis = "There is no monotonic trend in food prices over time (prices are stationary / random).";
  const alternativeHypothesis = "There is a statistically significant monotonic increasing or decreasing trend in food prices over time.";

  const decision = significant
    ? `Reject H₀: prices show a statistically significant ${trend} monotonic trend over time at α = 0.05.`
    : "Fail to reject H₀: insufficient evidence of a monotonic price trend over time at α = 0.05.";

  const interpretation = `Across the ${n} monthly time points (${sortedYm[0]} to ${sortedYm[sortedYm.length - 1]}) for ${commodity} (${market}), Kendall's S = ${sStat} with Kendall's τ = ${tau.toFixed(3)} and Z = ${zStatistic.toFixed(3)} (p = ${pValue < 0.0001 ? "< 0.0001" : pValue.toFixed(4)}). Sen's slope estimates a rate of change of ${sensSlopeMonthly >= 0 ? "+" : "−"}₹${Math.abs(sensSlopeMonthly).toFixed(3)}/kg per month (${sensSlopeAnnual >= 0 ? "+" : "−"}₹${Math.abs(sensSlopeAnnual).toFixed(2)}/kg annualized). ${significant ? `The ${trend} trend is statistically significant.` : "The observed trend is not statistically significant at α = 0.05."}`;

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
    assumptionNote,
  };
}

// ---------------------------------------------------------------------------
// 7. Friedman Test (Two-way non-parametric repeated measures / block design)
// ---------------------------------------------------------------------------

export interface FriedmanMonthRow {
  monthIndex: number;
  monthName: string;
  prices: Record<number, number>;
  ranks: Record<number, number>;
}

export interface FriedmanYearRank {
  year: number;
  rankSum: number;
  meanRank: number;
  meanPrice: number;
  medianPrice: number;
  minPrice: number;
  maxPrice: number;
}

export interface FriedmanPairwiseRow {
  pair: string;
  yearA: number;
  yearB: number;
  meanRankA: number;
  meanRankB: number;
  diffMeanRank: number;
  standardError: number;
  zStatistic: number;
  pValueUnadjusted: number;
  pValueAdjusted: number;
  significant: boolean;
}

export function friedmanTest(
  db: DatabaseSync,
  commodity: string,
  market: "retail" | "wholesale" = "retail",
  aggregation: "monthly_mean" | "monthly_median" = "monthly_mean",
  years?: number[]
) {
  if (aggregation !== "monthly_mean" && aggregation !== "monthly_median") {
    throw new HttpError(400, "Invalid aggregation: use 'monthly_mean' or 'monthly_median'.");
  }

  const allAvailable = availableYears(db, commodity, market);
  const selectedYears = (years && years.length > 0 ? years : allAvailable).filter(y => allAvailable.includes(y)).sort();

  if (selectedYears.length < 3) {
    throw new HttpError(400, `Friedman test requires at least 3 years to compare; found ${selectedYears.length}.`);
  }

  const k = selectedYears.length;

  // Retrieve data for each year and month
  // Month -> Year -> Price
  const monthlyData = new Map<number, Map<number, number>>();
  for (let m = 1; m <= 12; m++) monthlyData.set(m, new Map<number, number>());

  for (const y of selectedYears) {
    const rows = db.prepare(`SELECT substr(date, 6, 2) AS mm, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL`)
      .all(commodity, `${y}-01-01`, `${y}-12-31`) as { mm: string; p: number }[];

    const byMonth = new Map<number, number[]>();
    for (const r of rows) {
      const m = Number(r.mm);
      if (!byMonth.has(m)) byMonth.set(m, []);
      byMonth.get(m)!.push(r.p);
    }

    for (const [m, vals] of byMonth.entries()) {
      if (vals.length > 0) {
        const val = aggregation === "monthly_median" ? medianOf(vals) : avg(vals);
        monthlyData.get(m)!.set(y, val);
      }
    }
  }

  // Find common months (blocks) present across ALL selected years
  const commonMonths: number[] = [];
  for (let m = 1; m <= 12; m++) {
    const yearMap = monthlyData.get(m)!;
    if (selectedYears.every(y => yearMap.has(y))) {
      commonMonths.push(m);
    }
  }

  const b = commonMonths.length;
  if (b < 3) {
    throw new HttpError(422, `Friedman test requires at least 3 common calendar months across all selected years; found ${b}. Adjust selected years or use a period with balanced data.`);
  }

  // Rank years within each month block
  const matrix: FriedmanMonthRow[] = [];
  let sumTies = 0;

  for (const m of commonMonths) {
    const yearMap = monthlyData.get(m)!;
    const yearPrices = selectedYears.map(y => ({ year: y, price: yearMap.get(y)! }));

    // Sort ascending by price to assign ranks 1..k
    const sorted = [...yearPrices].sort((a, b) => a.price - b.price);
    const ranks: Record<number, number> = {};
    const prices: Record<number, number> = {};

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
        sumTies += (count ** 3 - count);
      }
      i = j;
    }

    for (const yp of yearPrices) {
      prices[yp.year] = yp.price;
    }

    matrix.push({
      monthIndex: m,
      monthName: MONTH_NAMES[m - 1],
      prices,
      ranks,
    });
  }

  // Calculate rank sums for each year
  const yearRanks: FriedmanYearRank[] = selectedYears.map(y => {
    let rankSum = 0;
    const pricesList: number[] = [];
    for (const row of matrix) {
      rankSum += row.ranks[y];
      pricesList.push(row.prices[y]);
    }
    const meanRank = rankSum / b;
    const sortedP = [...pricesList].sort((a, b) => a - b);
    return {
      year: y,
      rankSum,
      meanRank,
      meanPrice: avg(pricesList),
      medianPrice: medianOf(pricesList),
      minPrice: sortedP[0],
      maxPrice: sortedP[sortedP.length - 1],
    };
  });

  // Unadjusted Friedman statistic Q
  const sumRankSquares = yearRanks.reduce((s, yr) => s + yr.rankSum ** 2, 0);
  const qUnadjusted = (12 / (b * k * (k + 1))) * sumRankSquares - 3 * b * (k + 1);

  // Tie correction factor: C = 1 - sum(t^3 - t) / (b * k * (k^2 - 1))
  const denomTies = b * k * (k ** 2 - 1);
  const tieFactor = denomTies > 0 ? 1 - sumTies / denomTies : 1;
  const qTieCorrected = tieFactor > 0 ? qUnadjusted / tieFactor : qUnadjusted;

  const df = k - 1;
  const pValue = chiSqRightTailP(qTieCorrected, df);
  const significant = pValue < 0.05;

  // Kendall's W (Coefficient of Concordance)
  const kendallsW = b * (k - 1) > 0 ? Math.max(0, Math.min(1, qUnadjusted / (b * (k - 1)))) : 0;
  const concordanceStrength = kendallsW < 0.1 ? "negligible" : kendallsW < 0.3 ? "weak" : kendallsW < 0.5 ? "moderate" : "strong";

  // Post-hoc pairwise comparisons (Conover-Nemenyi with Bonferroni correction)
  const numComparisons = (k * (k - 1)) / 2;
  const seRanks = Math.sqrt((k * (k + 1)) / (6 * b));
  const pairwiseComparisons: FriedmanPairwiseRow[] = [];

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
        significant: pAdj < 0.05,
      });
    }
  }

  const sortedByMeanRank = [...yearRanks].sort((a, b) => b.meanRank - a.meanRank);
  const highestYear = sortedByMeanRank[0];
  const lowestYear = sortedByMeanRank[sortedByMeanRank.length - 1];

  const nullHypothesis = "Price distributions are identical across all selected years when controlling for calendar month.";
  const alternativeHypothesis = "At least one year differs significantly in price level across matched calendar months.";

  const decision = significant
    ? "Reject H₀: food prices differ significantly across the selected years when controlling for calendar months at α = 0.05."
    : "Fail to reject H₀: insufficient evidence of price differences across years after controlling for calendar months at α = 0.05.";

  const interpretation = `Across the ${k} years (${selectedYears.join(", ")}) evaluated over ${b} matched calendar months (${matrix.map(m => m.monthName).join(", ")}) for ${commodity} (${market}), Friedman Q = ${qTieCorrected.toFixed(2)} with df = ${df} (p = ${pValue < 0.0001 ? "< 0.0001" : pValue.toFixed(4)}). Kendall's W = ${kendallsW.toFixed(3)} indicates ${concordanceStrength} rank concordance across months. The highest ranked price occurred in ${highestYear.year} (mean rank ${highestYear.meanRank.toFixed(1)}, median ₹${highestYear.medianPrice.toFixed(2)}/kg), while the lowest occurred in ${lowestYear.year} (mean rank ${lowestYear.meanRank.toFixed(1)}, median ₹${lowestYear.medianPrice.toFixed(2)}/kg). ${significant ? "The differences between years are statistically significant." : "The differences between years are not statistically significant at α = 0.05."}`;

  const assumptionNote = "The Friedman test is a non-parametric alternative to repeated-measures ANOVA. It treats each calendar month as a matching block, controlling for seasonality while comparing price ranks across calendar years. It assumes identical treatment conditions within blocks and mutual independence of blocks.";

  return {
    test: "Friedman Test",
    commodity,
    market,
    aggregation,
    k,
    blocks: b,
    commonMonths: matrix.map(m => m.monthName),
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
    assumptionNote,
  };
}

// ---------------------------------------------------------------------------
// 8. Levene's Test for Equality of Variances (Brown-Forsythe & classic Levene)
// ---------------------------------------------------------------------------

export interface LeveneGroupRow {
  year: number;
  observations: number;
  mean: number;
  median: number;
  variance: number;
  standardDeviation: number;
  mad: number;
  cv: number;
  meanDeviation: number;
  min: number;
  max: number;
}

export function leveneTest(
  db: DatabaseSync,
  commodity: string,
  market: "retail" | "wholesale" = "retail",
  variant: "brown_forsythe" | "classic_levene" = "brown_forsythe",
  aggregation: "monthly_mean" | "monthly_median" | "daily" = "monthly_mean",
  years?: number[]
) {
  if (variant !== "brown_forsythe" && variant !== "classic_levene") {
    throw new HttpError(400, "Invalid variant: use 'brown_forsythe' or 'classic_levene'.");
  }
  if (!["monthly_mean", "monthly_median", "daily"].includes(aggregation)) {
    throw new HttpError(400, "Invalid aggregation: use 'monthly_mean', 'monthly_median', or 'daily'.");
  }

  const allAvailable = availableYears(db, commodity, market);
  const selectedYears = (years && years.length > 0 ? years : allAvailable).filter(y => allAvailable.includes(y)).sort();

  if (selectedYears.length < 2) {
    throw new HttpError(400, `Levene's test requires at least 2 years to compare; found ${selectedYears.length}.`);
  }

  // Collect observations for each year
  interface GroupObs {
    year: number;
    values: number[];
  }

  const rawGroups: GroupObs[] = [];
  for (const y of selectedYears) {
    const rows = db.prepare(`SELECT date, substr(date, 1, 7) AS ym, price_inr_per_kg AS p FROM ${T[market]} WHERE commodity = ? AND date >= ? AND date <= ? AND price_inr_per_kg IS NOT NULL ORDER BY date`)
      .all(commodity, `${y}-01-01`, `${y}-12-31`) as { date: string; ym: string; p: number }[];

    if (rows.length === 0) continue;

    let vals: number[] = [];
    if (aggregation === "daily") {
      vals = rows.map(r => r.p);
    } else {
      const byYm = new Map<string, number[]>();
      for (const r of rows) {
        if (!byYm.has(r.ym)) byYm.set(r.ym, []);
        byYm.get(r.ym)!.push(r.p);
      }
      vals = [...byYm.values()].map(arr => (aggregation === "monthly_median" ? medianOf(arr) : avg(arr)));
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

  // Center values: median for Brown-Forsythe, mean for classic Levene
  const groupDeviations: { year: number; z: number[]; meanZ: number; center: number }[] = [];
  let grandSumZ = 0;

  for (const g of rawGroups) {
    const center = variant === "brown_forsythe" ? medianOf(g.values) : avg(g.values);
    const z = g.values.map(val => Math.abs(val - center));
    const meanZ = avg(z);
    grandSumZ += z.reduce((s, x) => s + x, 0);
    groupDeviations.push({ year: g.year, z, meanZ, center });
  }

  const grandMeanZ = grandSumZ / totalN;

  // Sum of squares for deviations: Between and Within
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

  // Group summary metrics
  const groups: LeveneGroupRow[] = rawGroups.map((g, idx) => {
    const gd = groupDeviations[idx];
    const n_i = g.values.length;
    const m = avg(g.values);
    const med = medianOf(g.values);
    const v = variance(g.values);
    const sd = Math.sqrt(v);
    const mad = medianOf(g.values.map(x => Math.abs(x - med)));
    const cv = m > 0 ? (sd / m) * 100 : 0;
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
      max: sortedP[sortedP.length - 1],
    };
  });

  const sortedByVar = [...groups].sort((a, b) => b.variance - a.variance);
  const mostVolatile = sortedByVar[0];
  const leastVolatile = sortedByVar[sortedByVar.length - 1];

  const variantName = variant === "brown_forsythe" ? "Brown-Forsythe Test (median-centered Levene)" : "Classic Levene's Test (mean-centered)";
  const nullHypothesis = "Food price variances (volatility) are equal across all selected years (homoscedasticity).";
  const alternativeHypothesis = "At least one year has a significantly different food price variance (heteroscedasticity).";

  const decision = significant
    ? "Reject H₀: food price volatility differs significantly across the selected years at α = 0.05 (heteroscedasticity confirmed)."
    : "Fail to reject H₀: insufficient evidence that food price volatility differs across years at α = 0.05 (equal variances / price stability).";

  const aggWord = aggregation === "monthly_mean" ? "monthly means" : aggregation === "monthly_median" ? "monthly medians" : "daily prices";
  const interpretation = `Across the ${k} years (${selectedYears.join(", ")}; total N = ${totalN} ${aggWord}) for ${commodity} (${market}), ${variantName} statistic W = ${wStatistic.toFixed(2)} with df = (${df1}, ${df2}) (p = ${pValue < 0.0001 ? "< 0.0001" : pValue.toFixed(4)}). The highest price volatility was observed in ${mostVolatile.year} (SD = ₹${mostVolatile.standardDeviation.toFixed(2)}/kg, CV = ${mostVolatile.cv.toFixed(1)}%, MAD = ₹${mostVolatile.mad.toFixed(2)}/kg), while the lowest occurred in ${leastVolatile.year} (SD = ₹${leastVolatile.standardDeviation.toFixed(2)}/kg, CV = ${leastVolatile.cv.toFixed(1)}%, MAD = ₹${leastVolatile.mad.toFixed(2)}/kg). ${significant ? "Price volatility differs significantly across years." : "Price volatility is statistically stable across the evaluated years at α = 0.05."}`;

  const assumptionNote = "Levene's test evaluates the equality of variances (homoscedasticity) across multiple groups. The Brown-Forsythe variant replaces the group mean with the group median, providing robust type I error control when food price distributions are skewed or non-normal. Rejecting H₀ indicates that price volatility (dispersion) changed substantially between calendar years.";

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
    assumptionNote,
  };
}
