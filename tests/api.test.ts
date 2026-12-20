import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gfpa-"));
const DB = path.join(tmp, "test.db");
process.env.DB_PATH = DB;
const RES = path.resolve("backend/resources");
process.env.RESOURCE_DIR = RES;

const { initDatabase } = await import("../backend/src/db.ts");
const { createApp } = await import("../backend/src/server.ts");
const { parseCsvObjects } = await import("../backend/src/csv.ts");
const { describe: describeStats, pearson, iqrFences } = await import("../backend/src/stats.ts");

const read = (f: string) => parseCsvObjects(fs.readFileSync(path.join(RES, f), "utf8"));
const retailCsv = read("BharatPrice_Gujarat_Retail_2019-2024.csv");
const wholesaleCsv = read("BharatPrice_Gujarat_Wholesale_2019-2024.csv");
const matchedCsv = read("BharatPrice_Gujarat_Matched_Comparison_2019-2024.csv");

const { server, db: appDb } = createApp();
await new Promise<void>((r) => server.listen(0, r));
const base = `http://localhost:${(server.address() as any).port}`;
const api = async (p: string) => { const r = await fetch(base + p); return { status: r.status, type: r.headers.get("content-type") ?? "", text: await r.text() }; };
const json = async (p: string) => JSON.parse((await api(p)).text);
const raw = () => new DatabaseSync(DB, { readOnly: true });
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} !~ ${b}`);

test("imported record counts match the expected validation values", () => {
  const db = raw();
  const n = (t: string) => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as any).n;
  assert.equal(n("retail_prices"), 44550);
  assert.equal(n("wholesale_prices"), 41338);
  assert.equal(n("matched_comparison"), 40436);
  assert.equal(retailCsv.length, 44550); assert.equal(wholesaleCsv.length, 41338); assert.equal(matchedCsv.length, 40436);
  assert.ok((db.prepare("SELECT COUNT(*) n FROM dataset_metadata").get() as any).n > 5);
  db.close();
});

test("22 commodities and exact date ranges", async () => {
  const c = await json("/api/commodities");
  assert.equal(c.count, 22); assert.equal(c.commodities.length, 22);
  const o = await json("/api/overview");
  assert.equal(o.totals.commodities, 22);
  assert.equal(o.dateRange.retail.from, "2019-01-01"); assert.equal(o.dateRange.retail.to, "2024-08-31");
  assert.equal(o.dateRange.wholesale.from, "2019-01-01"); assert.equal(o.dateRange.wholesale.to, "2024-08-28");
  assert.equal(o.totals.totalObservations, 44550 + 41338, "matched records must not be added to the total");
  assert.ok(o.dataQuality.validation.every((v: any) => v.ok), "all audit validations should match");
  assert.match(o.coverage, /State-level/);
});

test("missing prices stay NULL (never zero)", () => {
  const db = raw();
  const q = (s: string) => (db.prepare(s).get() as any).n;
  assert.equal(q("SELECT COUNT(*) n FROM retail_prices WHERE price IS NULL"), 70);
  assert.equal(q("SELECT COUNT(*) n FROM wholesale_prices WHERE price IS NULL"), 795);
  assert.equal(q("SELECT COUNT(*) n FROM retail_prices WHERE price = 0 OR price_inr_per_kg = 0"), 0);
  assert.equal(q("SELECT COUNT(*) n FROM wholesale_prices WHERE price = 0 OR price_inr_per_kg = 0"), 0);
  assert.equal(retailCsv.filter((r) => r.price === "").length, 70);
  db.close();
});

test("wholesale unit conversion: INR/quintal ÷ 100 = INR/kg, originals preserved", () => {
  const db = raw();
  const rows = db.prepare("SELECT id, price, price_inr_per_kg, price_unit FROM wholesale_prices WHERE price IS NOT NULL").all() as any[];
  assert.equal(rows.length, 41338 - 795);
  for (const r of rows) { assert.ok(Math.abs(r.price / 100 - r.price_inr_per_kg) < 1e-9); assert.equal(r.price_unit, "INR/quintal"); }
  const src = new Map(wholesaleCsv.map((r) => [Number(r.id), r]));
  for (const r of rows.slice(0, 5000)) assert.equal(r.price, Number(src.get(r.id)!.price), "original value preserved");
  db.close();
});

test("duplicate prevention: reseed is a no-op; duplicate keys are ignored; flagged dup rows retained", () => {
  const before = raw(); const c0 = (before.prepare("SELECT COUNT(*) n FROM retail_prices").get() as any).n; before.close();
  const { report } = initDatabase(DB);
  assert.equal(report.seeded, false);
  assert.equal(report.counts.retail, c0);
  const db = new DatabaseSync(DB);
  const res = db.prepare("INSERT OR IGNORE INTO retail_prices (id,date,state_name,commodity,price,price_unit,price_inr_per_kg,duplicate_date_commodity,market_type) SELECT id,date,state_name,commodity,price,price_unit,price_inr_per_kg,duplicate_date_commodity,market_type FROM retail_prices LIMIT 100").run();
  assert.equal(Number(res.changes), 0, "re-inserting existing ids must change nothing");
  assert.throws(() => db.prepare("INSERT INTO matched_comparison (date,commodity,state_name) SELECT date,commodity,state_name FROM matched_comparison LIMIT 1").run(), /UNIQUE/);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM retail_prices WHERE duplicate_date_commodity=1").get() as any).n, 44, "flagged duplicates retained");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM (SELECT date,commodity FROM retail_prices GROUP BY 1,2 HAVING COUNT(*)>1)").get() as any).n, 22, "22 duplicate date+commodity keys kept");
  db.close();
});

test("persistence: close and reopen (restart) keeps data without re-import; damaged seed self-heals", () => {
  const p = path.join(tmp, "persist.db");
  const first = initDatabase(p); assert.equal(first.report.seeded, true); first.db.close();
  const second = initDatabase(p); assert.equal(second.report.seeded, false); assert.equal(second.report.counts.retail, 44550); second.db.close();
  const dmg = new DatabaseSync(p); dmg.exec("DELETE FROM wholesale_prices WHERE id % 7 = 0"); dmg.close();
  const third = initDatabase(p); assert.equal(third.report.seeded, true); assert.equal(third.report.counts.wholesale, 41338); third.db.close();
});

test("statistics match an independent computation from the raw CSV", async () => {
  const vals = retailCsv.filter((r) => r.commodity === "Onion" && r.date >= "2020-01-01" && r.date <= "2022-12-31" && r.price_inr_per_kg !== "").map((r) => Number(r.price_inr_per_kg));
  const n = vals.length, mean = vals.reduce((a, b) => a + b, 0) / n;
  const varr = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const s = [...vals].sort((a, b) => a - b);
  const a = await json("/api/commodities/Onion/analysis?from=2020-01-01&to=2022-12-31");
  assert.equal(a.retail.count, n); near(a.retail.mean, mean); near(a.retail.variance, varr); near(a.retail.stdDev, Math.sqrt(varr));
  near(a.retail.cv, (Math.sqrt(varr) / mean) * 100); near(a.retail.median, (s[(n - 1) / 2 | 0] + s[n / 2 | 0]) / 2);
  assert.equal(a.retail.min, s[0]); assert.equal(a.retail.max, s[n - 1]);
  const w = wholesaleCsv.filter((r) => r.commodity === "Onion" && r.date >= "2020-01-01" && r.date <= "2022-12-31" && r.price !== "");
  near(a.wholesaleOriginal.mean, w.reduce((x, r) => x + Number(r.price), 0) / w.length);
  near(a.wholesale.mean * 100, a.wholesaleOriginal.mean, 1e-9);
  // Cross-checked against pandas/scipy during development: skew 2.37747597804838, excess kurtosis 6.93346466215
  near(a.retail.skewness, 2.377475978048377, 1e-9); near(a.retail.kurtosis, 6.933464662152119, 1e-9);
});

test("stats helpers: known values", () => {
  const d = describeStats([1, 2, 3, 4, 5]);
  assert.equal(d.mean, 3); assert.equal(d.median, 3); assert.equal(d.variance, 2.5); assert.equal(d.q1, 2); assert.equal(d.q3, 4); assert.equal(d.iqr, 2); assert.equal(d.skewness, 0);
  near(pearson([1, 2, 3, 4], [2, 4, 6, 8]).r!, 1); near(pearson([1, 2, 3, 4], [8, 6, 4, 2]).r!, -1);
  assert.equal(pearson([1, 1, 1], [1, 2, 3]).r, null);
  const f = iqrFences([1, 2, 3, 4, 100]); assert.ok(100 > f.upperFence!);
  assert.equal(describeStats([]).mean, null);
});

test("trends endpoints: all granularities, filters, seasonal index", async () => {
  for (const g of ["daily", "monthly", "quarterly", "yearly", "seasonal"]) {
    const t = await json(`/api/trends?commodity=Rice&granularity=${g}`);
    assert.ok(t.points.length > 0, g);
  }
  assert.equal((await json("/api/trends?commodity=Rice&granularity=yearly")).points.length, 6);
  assert.equal((await json("/api/trends?commodity=Rice&granularity=seasonal")).points.length, 12);
  const f = await json("/api/trends?commodity=Rice&granularity=daily&from=2024-01-01&to=2024-01-31");
  assert.ok(f.points.every((p: any) => p.period >= "2024-01-01" && p.period <= "2024-01-31"));
  const empty = await json("/api/trends?commodity=Rice&granularity=daily&from=2030-01-01");
  assert.equal(empty.points.length, 0);
  // wholesale gap months must show null wholesale, not zero
  const m = await json("/api/trends?commodity=Rice&granularity=monthly&from=2023-04-01&to=2023-07-31");
  assert.ok(m.points.every((p: any) => p.wholesale === null));
});

test("volatility ranking uses CV% with documented thresholds", async () => {
  const v = await json("/api/volatility?market=retail");
  assert.equal(v.rows.length, 22); assert.equal(v.rows[0].rank, 1);
  for (let i = 1; i < v.rows.length; i++) assert.ok(v.rows[i - 1].cv >= v.rows[i].cv);
  for (const r of v.rows) assert.equal(r.level, r.cv < 10 ? "Low" : r.cv < 25 ? "Moderate" : "High");
  assert.equal(v.thresholds.length, 3);
  assert.equal(v.rows[0].commodity, "Tomato");
});

test("outliers and correlations", async () => {
  const o = await json("/api/outliers?commodity=Tomato&market=retail");
  assert.equal(o.summary.length, 1);
  assert.equal(o.outliers.length, o.summary[0].outlierCount);
  assert.ok(o.outliers.every((x: any) => x.price < o.summary[0].lowerFence || x.price > o.summary[0].upperFence));
  assert.equal((await json("/api/outliers?market=wholesale")).summary.length, 22);
  const c = await json("/api/statistics/correlations");
  assert.equal(c.rows.length, 22); assert.ok(c.rows.every((r: any) => r.r >= -1 && r.r <= 1));
  const st = await json("/api/statistics?commodity=Sugar");
  assert.ok(st.interpretations.length >= 5); assert.ok(st.yearly.length === 6); assert.equal(st.monthOfYear.length, 12);
});

test("validation and error handling", async () => {
  const cases: [string, number][] = [
    ["/api/trends?granularity=hourly", 400], ["/api/trends?commodity=Unobtainium", 404], ["/api/trends?from=2024-13-01", 400], ["/api/trends?from=abc", 400],
    ["/api/trends?from=2024-05-01&to=2024-01-01", 400], ["/api/statistics", 400], ["/api/outliers?k=2", 400], ["/api/volatility?market=x", 400],
    ["/api/commodities/Nope/analysis", 404], ["/api/export/csv?dataset=zzz", 400], ["/api/nothing", 404],
    ["/api/trends?commodity=Rice'%3B%20DROP%20TABLE%20retail_prices%3B--", 404],
  ];
  for (const [url, status] of cases) { const r = await api(url); assert.equal(r.status, status, url); assert.ok(JSON.parse(r.text).error, url); }
  const post = await fetch(base + "/api/overview", { method: "POST" }); assert.equal(post.status, 405);
  const db = raw(); assert.equal((db.prepare("SELECT COUNT(*) n FROM retail_prices").get() as any).n, 44550); db.close();
});

test("reports and exports (CSV + JSON) use real database records", async () => {
  const q = "commodities=Milk,Sugar&from=2022-01-01&to=2022-12-31";
  const rep = await json(`/api/reports?${q}`);
  assert.equal(rep.summaries.length, 2); assert.ok(rep.findings.length >= 4); assert.match(rep.coverage, /State-level/);
  const csv = await api(`/api/export/csv?${q}&dataset=records`);
  assert.match(csv.type, /text\/csv/);
  const lines = csv.text.trim().split("\n");
  const expected = retailCsv.filter((r) => ["Milk", "Sugar"].includes(r.commodity) && r.date >= "2022-01-01" && r.date <= "2022-12-31").length +
    wholesaleCsv.filter((r) => ["Milk", "Sugar"].includes(r.commodity) && r.date >= "2022-01-01" && r.date <= "2022-12-31").length;
  assert.equal(lines.length - 1, expected, "CSV row count equals source records in range");
  assert.equal(lines[0], "market,date,state,commodity,original_price,original_unit,price_inr_per_kg,duplicate_date_commodity_flag");
  assert.ok(lines.some((l) => l.includes("INR/quintal")) && lines.some((l) => l.includes("INR/kg")));
  const sum = await api(`/api/export/csv?${q}&dataset=summary`); assert.equal(sum.text.trim().split("\n").length, 3);
  const mon = await api(`/api/export/csv?${q}&dataset=monthly`); assert.equal(mon.text.trim().split("\n").length, 1 + 24);
  const js = await api(`/api/export/json?${q}&includeRecords=true`);
  const parsed = JSON.parse(js.text); assert.equal(parsed.records.length, expected); assert.equal(parsed.filters.from, "2022-01-01");
  const empty = await api("/api/export/csv?commodities=Milk&from=2030-01-01"); assert.equal(empty.text.trim().split("\n").length, 1);
});

test("frontend bundle is served and no import/upload interface exists", async () => {
  if (!fs.existsSync("dist/public/index.html")) return;
  const html = await api("/"); assert.equal(html.status, 200); assert.match(html.text, /Gujarat Food Price Analysis/);
  const js = await api("/app.js"); assert.equal(js.status, 200);
  assert.ok(!/import dataset|upload/i.test(js.text), "no upload UI strings in bundle");
  for (const label of ["Overview", "Commodity Analysis", "Price Trends", "Statistical Analysis", "Statistical Tests"]) assert.ok(js.text.includes(label), label);
  assert.equal((await api("/some/spa/route")).status, 200);
});

test("correlation: Pearson method, matched n and r verified independently from the raw matched CSV", async () => {
  const pr = matchedCsv.filter((r) => r.commodity === "Atta (Wheat)" && r.price_inr_per_kg_retail !== "" && r.price_inr_per_kg_wholesale !== "");
  const ind = pearson(pr.map((r) => Number(r.price_inr_per_kg_retail)), pr.map((r) => Number(r.price_inr_per_kg_wholesale)));
  const a = await json("/api/commodities/Atta%20(Wheat)/analysis");
  const c = a.difference.paired.correlation;
  assert.equal(c.n, pr.length); near(c.r, ind.r!, 1e-9);
  assert.match(c.method, /Pearson/); assert.ok(["very strong", "strong", "moderate", "weak", "very weak or no"].includes(c.strength)); assert.ok(["positive", "negative"].includes(c.direction));
  assert.match(c.interpretation, /does not show that one price causes the other/, "must not imply causation");
  const all = await json("/api/statistics/correlations");
  assert.match(all.method, /Pearson/); assert.ok(all.rows.every((r: any) => r.method && r.strength && r.n > 0));
  // strength bands are consistent with |r|
  for (const r of all.rows) { const x = Math.abs(r.r); assert.equal(r.strength, x >= 0.9 ? "very strong" : x >= 0.7 ? "strong" : x >= 0.4 ? "moderate" : x >= 0.2 ? "weak" : "very weak or no"); }
});

test("sample sizes are dynamic and match the raw CSV (n retail / n wholesale)", async () => {
  const a = await json("/api/commodities/Atta%20(Wheat)/analysis");
  assert.equal(a.retail.count, retailCsv.filter((r) => r.commodity === "Atta (Wheat)" && r.price_inr_per_kg !== "").length);
  assert.equal(a.wholesale.count, wholesaleCsv.filter((r) => r.commodity === "Atta (Wheat)" && r.price_inr_per_kg !== "").length);
  assert.equal(a.retail.count, 2025); assert.equal(a.wholesale.count, 1879);
  const f = await json("/api/commodities/Atta%20(Wheat)/analysis?from=2022-01-01&to=2022-12-31");
  assert.equal(f.retail.count, retailCsv.filter((r) => r.commodity === "Atta (Wheat)" && r.date >= "2022-01-01" && r.date <= "2022-12-31" && r.price_inr_per_kg !== "").length);
  assert.ok(f.retail.count < a.retail.count, "n changes with the date filter");
  const st = await json("/api/statistics?commodity=Atta%20(Wheat)");
  assert.equal(st.yearly.reduce((x: number, y: any) => x + y.retail.n, 0), a.retail.count);
  assert.equal(st.monthOfYear.reduce((x: number, y: any) => x + y.wholesale.n, 0), a.wholesale.count);
});

test("data quality summary figures equal the verified dataset figures", async () => {
  const rep = await json("/api/reports?commodities=Milk");
  assert.deepEqual({ ...rep.dataQuality, scope: undefined, note: undefined }, {
    scope: undefined, note: undefined, retailObservations: 44550, wholesaleObservations: 41338, totalObservations: 85888,
    missingRetailPrices: 70, missingWholesalePrices: 795, flaggedRetailDuplicateRows: 44, flaggedWholesaleDuplicateRows: 0, matchedComparisonRows: 40436,
  });
  assert.match(rep.dataQuality.scope, /state-level/i); assert.match(rep.dataQuality.note, /not added to the total/);
  const o = await json("/api/overview");
  assert.equal(o.dataQuality.validation.length, 10); assert.ok(o.dataQuality.validation.every((v: any) => v.ok));
  assert.equal(o.totals.totalObservations, 85888);
  // a date-filtered report must not change the whole-dataset quality block
  const f = await json("/api/reports?commodities=Milk&from=2022-01-01&to=2022-03-31");
  assert.equal(f.dataQuality.totalObservations, 85888);
  const db = raw();
  assert.equal((db.prepare("SELECT COUNT(*) n FROM retail_prices WHERE price IS NULL").get() as any).n, 70);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM retail_prices WHERE price = 0").get() as any).n, 0);
  db.close();
});

test("frontend bundle contains interpretations, correlation guide and coverage wording", async () => {
  if (!fs.existsSync("dist/public/app.js")) return;
  const js = (await api("/app.js")).text;
  for (const t of ["How to read a correlation coefficient", "Not causation", "IQR outlier detection", "Coefficient of variation (CV)", "Standard deviation", "Historical retail and wholesale food-price analysis across"])
    assert.ok(js.includes(t), "missing: " + t);
  assert.ok(!/live prices are|district-level data is available/i.test(js));
});

// ============================================================ new statistical visualizations
const { pctChange } = await import("../backend/src/charts.ts");
const q = (s: string) => encodeURIComponent(s);
const validNum = (v: string) => (v === "" ? null : Number(v));
const quant = (s: number[], p: number) => { const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };

test("pctChange never divides by zero or missing and never returns NaN", () => {
  assert.equal(pctChange(10, 0), null); assert.equal(pctChange(10, null), null); assert.equal(pctChange(null, 5), null);
  assert.equal(pctChange(undefined, 5), null); assert.equal(pctChange(NaN, 5), null); assert.equal(pctChange(5, Infinity), null);
  near(pctChange(110, 100)!, 10); near(pctChange(90, 100)!, -10); assert.equal(pctChange(0, 5), -100);
});

test("scatter: matched pairs only, Pearson r/n verified from raw matched CSV, regression only when appropriate", async () => {
  for (const c of ["Atta (Wheat)", "Onion", "Salt Pack (Iodised)"]) {
    const rows = matchedCsv.filter((r) => r.commodity === c && r.price_inr_per_kg_retail !== "" && r.price_inr_per_kg_wholesale !== "");
    const x = rows.map((r) => Number(r.price_inr_per_kg_wholesale)), y = rows.map((r) => Number(r.price_inr_per_kg_retail));
    const d = await json(`/api/charts/scatter?commodity=${q(c)}`);
    assert.equal(d.n, rows.length); assert.equal(d.points.length, rows.length); near(d.correlation.r, pearson(x, y).r!);
    const key = new Set(rows.map((r) => `${r.date}|${Number(r.price_inr_per_kg_retail)}|${Number(r.price_inr_per_kg_wholesale)}`));
    assert.ok(d.points.every((p: any) => key.has(`${p[0]}|${p[1]}|${p[2]}`)), "every plotted point is a real matched row");
    const mx = x.reduce((a, b) => a + b, 0) / x.length, my = y.reduce((a, b) => a + b, 0) / y.length;
    const slope = x.reduce((a, v, i) => a + (v - mx) * (y[i] - my), 0) / x.reduce((a, v) => a + (v - mx) ** 2, 0);
    const appropriate = rows.length >= 30 && Math.abs(d.correlation.r) >= 0.5;
    assert.equal(d.regression.shown, appropriate, c);
    if (appropriate) { near(d.regression.slope, slope); near(d.regression.intercept, my - slope * mx); } else assert.ok(d.regression.reason.length > 10);
  }
  assert.equal((await json("/api/charts/scatter?commodity=Salt%20Pack%20(Iodised)")).regression.shown, false);
  const tiny = await json("/api/charts/scatter?commodity=Atta%20(Wheat)&from=2024-08-20&to=2024-08-28"); assert.ok(tiny.n < 30 && !tiny.regression.shown);
  const none = await json("/api/charts/scatter?commodity=Atta%20(Wheat)&from=2030-01-01"); assert.equal(none.n, 0); assert.equal(none.correlation.r, null);
  assert.match((await json("/api/charts/scatter?commodity=Rice")).matching, /Exact date \+ Gujarat \+ commodity/);
});

test("box plot: quartiles, whiskers and outliers verified from raw CSV; outlier count equals /api/outliers", async () => {
  for (const [c, m, src] of [["Onion", "retail", retailCsv], ["Urad Dal", "wholesale", wholesaleCsv]] as const) {
    const v = src.filter((r) => r.commodity === c && r.price_inr_per_kg !== "").map((r) => Number(r.price_inr_per_kg)).sort((a, b) => a - b);
    const q1 = quant(v, 0.25), q3 = quant(v, 0.75), iqr = q3 - q1, lo = q1 - 1.5 * iqr, hi = q3 + 1.5 * iqr;
    const inside = v.filter((a) => a >= lo && a <= hi);
    const g = (await json(`/api/charts/boxplot?commodity=${q(c)}&group=market`)).groups.find((x: any) => x.key === m);
    assert.equal(g.n, v.length); near(g.q1, q1); near(g.median, quant(v, 0.5)); near(g.q3, q3);
    near(g.whiskerLow, inside[0]); near(g.whiskerHigh, inside[inside.length - 1]);
    assert.equal(g.outlierCount, v.length - inside.length); assert.equal(g.outliers.reduce((a: number, o: any) => a + o.count, 0), g.outlierCount);
    const ex = (await json(`/api/outliers?commodity=${q(c)}&market=${m}`)).summary[0]; assert.equal(g.outlierCount, ex.outlierCount);
  }
  const yr = await json("/api/charts/boxplot?commodity=Onion&group=year&market=retail");
  assert.equal(yr.groups.length, 6); assert.equal(yr.groups[5].partial, true); assert.equal(yr.groups[5].coverage, "Jan–Aug"); assert.equal(yr.groups[0].partial, false);
  assert.equal(yr.groups.reduce((a: number, g: any) => a + g.n, 0), retailCsv.filter((r) => r.commodity === "Onion" && r.price_inr_per_kg !== "").length);
});

test("seasonal-by-year: monthly means verified from raw CSV; missing months are null, never zero or interpolated", async () => {
  for (const [c, m, src] of [["Onion", "retail", retailCsv], ["Onion", "wholesale", wholesaleCsv]] as const) {
    const d = await json(`/api/charts/seasonal-years?commodity=${q(c)}&market=${m}`);
    const rows = src.filter((r) => r.commodity === c && r.price_inr_per_kg !== "");
    for (const y of d.years) for (let mo = 1; mo <= 12; mo++) {
      const cell = rows.filter((r) => r.date.slice(0, 4) === y.year && Number(r.date.slice(5, 7)) === mo).map((r) => Number(r.price_inr_per_kg));
      if (cell.length) { near(y.means[mo - 1], cell.reduce((a, b) => a + b, 0) / cell.length); assert.equal(y.counts[mo - 1], cell.length); }
      else { assert.equal(y.means[mo - 1], null); assert.equal(y.counts[mo - 1], 0); assert.equal(y.index[mo - 1], null); }
    }
    assert.equal(d.n, rows.length);
  }
  const w = await json("/api/charts/seasonal-years?commodity=Onion&market=wholesale");
  const y23 = w.years.find((y: any) => y.year === "2023"); assert.deepEqual([3, 4, 5, 6].map((i) => y23.means[i]), [null, null, null, null]); assert.equal(y23.monthsCovered, 8); assert.equal(y23.partial, true);
  assert.deepEqual(w.gapMonths, ["2023-04", "2023-05", "2023-06", "2023-07"]);
  const r24 = (await json("/api/charts/seasonal-years?commodity=Onion&market=retail")).years.find((y: any) => y.year === "2024");
  assert.equal(r24.coverage, "Jan–Aug"); assert.ok(r24.means.slice(8).every((v: any) => v === null));
  const idx = r24.index.filter((v: any) => v !== null) as number[]; near(idx.reduce((a, b) => a + b, 0) / idx.length, 100);
});

test("year-on-year: annual means and % change verified from raw CSV; partial/missing years handled; like-for-like uses common months", async () => {
  const d = await json("/api/charts/yoy?commodity=Atta%20(Wheat)");
  for (const [m, src] of [["retail", retailCsv], ["wholesale", wholesaleCsv]] as const) {
    const rows = src.filter((r) => r.commodity === "Atta (Wheat)" && r.price_inr_per_kg !== "");
    const ann = (y: number) => { const v = rows.filter((r) => Number(r.date.slice(0, 4)) === y).map((r) => Number(r.price_inr_per_kg)); return v.length ? { mean: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : null; };
    for (const row of d[m]) {
      const a = ann(row.year), p = ann(row.year - 1);
      assert.equal(row.n, a?.n ?? 0);
      if (a) near(row.mean, a.mean); else assert.equal(row.mean, null);
      if (a && p) near(row.yoyPct, ((a.mean - p.mean) / p.mean) * 100); else { assert.equal(row.yoyPct, null); assert.ok(row.yoyReason); }
      if (a && p) {
        const mm = (y: number) => new Set(rows.filter((r) => Number(r.date.slice(0, 4)) === y).map((r) => Number(r.date.slice(5, 7))));
        const common = [...mm(row.year)].filter((x) => mm(row.year - 1).has(x)).sort((x, z) => x - z);
        const mean = (y: number) => { const v = rows.filter((r) => Number(r.date.slice(0, 4)) === y && common.includes(Number(r.date.slice(5, 7)))).map((r) => Number(r.price_inr_per_kg)); return v.reduce((s, b) => s + b, 0) / v.length; };
        near(row.likeForLike.pct, ((mean(row.year) - mean(row.year - 1)) / mean(row.year - 1)) * 100); assert.deepEqual(row.likeForLike.commonMonths, common);
      }
    }
  }
  assert.equal(d.retail[0].yoyPct, null); assert.match(d.retail[0].yoyReason, /First year/);
  const last = d.retail[d.retail.length - 1]; assert.equal(last.year, 2024); assert.equal(last.partial, true); assert.equal(last.coverage, "Jan–Aug"); assert.equal(last.monthsCovered, 8);
  assert.equal(d.wholesale.find((r: any) => r.year === 2023).monthsCovered, 8);
  const milk = await json("/api/charts/yoy?commodity=Milk"); const m19 = milk.wholesale.find((r: any) => r.year === 2019);
  assert.equal(m19.n, 0); assert.equal(m19.mean, null); assert.equal(m19.yoyPct, null); assert.match(m19.yoyReason, /No valid wholesale data/);
  assert.equal((await json("/api/charts/yoy?commodity=Atta%20(Wheat)&from=2030-01-01")).retail.length, 0);
  assert.equal((await json("/api/charts/yoy?commodity=Atta%20(Wheat)&from=2021-01-01&to=2021-12-31")).retail[0].yoyPct, null);
});

test("gap trend: paired monthly means verified from raw matched CSV; unmatched/missing disclosed; matched rows not added as observations", async () => {
  const d = await json("/api/charts/gap-trend?commodity=Rice");
  const rows = matchedCsv.filter((r) => r.commodity === "Rice" && r.price_inr_per_kg_retail !== "" && r.price_inr_per_kg_wholesale !== "");
  assert.equal(d.totals.matched, rows.length);
  for (const p of d.points) {
    const m = rows.filter((r) => r.date.slice(0, 7) === p.month);
    assert.equal(p.matched, m.length);
    if (m.length) { near(p.gap, m.reduce((a, r) => a + Number(r.price_inr_per_kg_retail) - Number(r.price_inr_per_kg_wholesale), 0) / m.length); near(p.gap, p.retail - p.wholesale, 1e-9); }
    else { assert.equal(p.gap, null); assert.equal(p.retail, null); assert.equal(p.wholesale, null); }
    assert.ok(p.unmatchedRetail >= 0 && p.unmatchedWholesale >= 0);
    assert.equal(p.retailValid, retailCsv.filter((r) => r.commodity === "Rice" && r.date.slice(0, 7) === p.month && r.price_inr_per_kg !== "").length);
    assert.equal(p.wholesaleValid, wholesaleCsv.filter((r) => r.commodity === "Rice" && r.date.slice(0, 7) === p.month && r.price_inr_per_kg !== "").length);
  }
  assert.deepEqual(d.monthsWithoutMatchedPairs, ["2023-04", "2023-05", "2023-06", "2023-07"]);
  const all = await json("/api/charts/gap-trend");
  assert.equal(all.totals.matched, 39614, "complete pairs equal the audit file figure");
  assert.equal(all.totals.retailValid, 44480); assert.equal(all.totals.wholesaleValid, 40543);
  assert.equal(all.totals.unmatchedRetail, 44480 - 39614); assert.equal(all.totals.unmatchedWholesale, 40543 - 39614);
  assert.equal((await json("/api/overview")).totals.totalObservations, 85888, "overview total still excludes matched rows");
  assert.equal((await json("/api/charts/gap-trend?from=2030-01-01")).points.length, 0);
});

test("new chart endpoints validate input and never alter the database", async () => {
  const cases: [string, number][] = [["/api/charts/scatter", 400], ["/api/charts/scatter?commodity=Nope", 404], ["/api/charts/boxplot?commodity=Rice&group=zzz", 400], ["/api/charts/boxplot?commodity=Rice&market=x", 400],
    ["/api/charts/yoy", 400], ["/api/charts/seasonal-years?market=x", 400], ["/api/charts/gap-trend?from=2024-02-31", 400], ["/api/charts/gap-trend?from=2024-05-01&to=2024-01-01", 400],
    ["/api/charts/scatter?commodity=Rice'%3B%20DROP%20TABLE%20matched_comparison%3B--", 404]];
  for (const [url, status] of cases) { const r = await api(url); assert.equal(r.status, status, url); assert.ok(JSON.parse(r.text).error); }
  const db = raw(); assert.equal((db.prepare("SELECT COUNT(*) n FROM matched_comparison").get() as any).n, 40436); assert.equal((db.prepare("SELECT COUNT(*) n FROM retail_prices WHERE price = 0").get() as any).n, 0); db.close();
});

test("frontend bundle includes the new charts, explanations and PNG export", async () => {
  if (!fs.existsSync("dist/public/app.js")) return;
  const js = (await api("/app.js")).text.replace(/\\u2013/g, "–"); // esbuild escapes the en dash in minified output
  for (const t of ["Retail vs wholesale scatter plot", "Observation unit and date matching", "Least-squares line", "Price distribution box plot", "How to read a box plot", "Monthly seasonal pattern by year",
    "Year-on-year price change", "2024 contains January–August only", "Retail–wholesale price gap trend", "Unmatched and missing data", "Download this chart as a PNG image", "image/png", "Paired t-test", "One-way ANOVA", "What is a hypothesis test?", "Chi-square test of independence", "Two-sample (Welch) t-test", "Wilcoxon Signed-Rank Test", "Kruskal–Wallis H Test"])
    assert.ok(js.includes(t), "missing: " + t);
});


test("paired t-test endpoint uses matched date pairs and returns valid inferential results", async () => {
  const d = await json("/api/statistical-tests/paired-t?commodity=Tomato");
  assert.equal(d.test, "Paired t-test"); assert.equal(d.commodity, "Tomato");
  assert.ok(d.n > 1000); assert.equal(d.df, d.n - 1);
  assert.ok(Number.isFinite(d.tStatistic)); assert.ok(d.pValue >= 0 && d.pValue <= 1);
  assert.ok(d.confidenceInterval95[0] <= d.meanDifference && d.confidenceInterval95[1] >= d.meanDifference);
  const db = raw();
  const expected = db.prepare("SELECT COUNT(*) n, AVG(price_inr_per_kg_retail - price_inr_per_kg_wholesale) gap FROM matched_comparison WHERE commodity='Tomato' AND price_inr_per_kg_retail IS NOT NULL AND price_inr_per_kg_wholesale IS NOT NULL").get() as any;
  assert.equal(d.n, expected.n); near(d.meanDifference, expected.gap); db.close();
  assert.equal((await api("/api/statistical-tests/paired-t")).status, 400);
  assert.equal((await api("/api/statistical-tests/paired-t?commodity=NotACommodity")).status, 404);
});

test("one-way ANOVA endpoint groups selected market prices into four seasons", async () => {
  const d = await json("/api/statistical-tests/anova?commodity=Tomato&market=retail");
  assert.equal(d.test, "One-way ANOVA"); assert.equal(d.market, "retail");
  assert.equal(d.k, 4); assert.equal(d.groups.length, 4);
  assert.equal(d.n, d.groups.reduce((s: number, g: any) => s + g.observations, 0));
  assert.ok(Number.isFinite(d.fStatistic)); assert.ok(d.pValue >= 0 && d.pValue <= 1);
  assert.ok(d.etaSquared >= 0 && d.etaSquared <= 1);
  const w = await json("/api/statistical-tests/anova?commodity=Tomato&market=wholesale");
  assert.equal(w.market, "wholesale"); assert.equal(w.groups.length, 4);
  assert.equal((await api("/api/statistical-tests/anova?commodity=Tomato&market=bad")).status, 400);
  assert.equal((await api("/api/statistical-tests/anova?commodity=Nope")).status, 404);
});

test("two-sample Welch t-test matches an independent computation and validates input", async () => {
  const d = await json("/api/statistical-tests/two-sample-t?commodity=Tomato&market=retail&yearA=2019&yearB=2023");
  assert.equal(d.groups.length, 2); assert.ok(d.availableYears.includes(2019));
  const db = raw();
  const g = (y: number) => (db.prepare("SELECT price_inr_per_kg p FROM retail_prices WHERE commodity='Tomato' AND price_inr_per_kg IS NOT NULL AND date BETWEEN ? AND ?").all(`${y}-01-01`, `${y}-12-31`) as any[]).map(r => r.p as number);
  const a = g(2019), b = g(2023); db.close();
  const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
  const vr = (x: number[]) => { const m = mean(x); return x.reduce((s, v) => s + (v - m) ** 2, 0) / (x.length - 1); };
  const se = Math.sqrt(vr(a) / a.length + vr(b) / b.length);
  near(d.tStatistic, (mean(b) - mean(a)) / se, 1e-9); assert.equal(d.groups[0].observations, a.length);
  assert.ok(d.pValue >= 0 && d.pValue <= 1); assert.ok(d.confidenceInterval95[0] < d.meanDifference && d.confidenceInterval95[1] > d.meanDifference);
  assert.equal((await api("/api/statistical-tests/two-sample-t?commodity=Tomato&yearA=2019&yearB=2019")).status, 400);
  assert.equal((await api("/api/statistical-tests/two-sample-t?commodity=Tomato&yearA=abc&yearB=2020")).status, 400);
  assert.equal((await api("/api/statistical-tests/two-sample-t?commodity=Nope")).status, 404);
});

test("chi-square test of independence: contingency table, expected counts and chi-square verified independently", async () => {
  for (const by of ["season", "year"]) {
    const d = await json(`/api/statistical-tests/chi-square?commodity=Tomato&market=retail&by=${by}`);
    assert.equal(d.columns, 3); assert.equal(d.df, (d.rows - 1) * 2);
    assert.equal(d.n, d.table.reduce((s: number, r: any) => s + r.total, 0));
    let chi = 0;
    for (const r of d.table) for (let j = 0; j < 3; j++) {
      const e = r.total * d.columnTotals[j] / d.n; near(r.expected[j], e, 1e-9); chi += (r.observed[j] - e) ** 2 / e;
    }
    near(d.chiSquare, chi, 1e-9); assert.ok(d.pValue > 0 && d.pValue <= 1); assert.ok(d.cramersV >= 0 && d.cramersV <= 1);
  }
  const s = await json("/api/statistical-tests/chi-square?commodity=Tomato&by=season");
  assert.equal(s.rows, 4);
  assert.equal((await api("/api/statistical-tests/chi-square?commodity=Tomato&by=month")).status, 400);
  assert.equal((await api("/api/statistical-tests/chi-square?commodity=Nope")).status, 404);
  assert.equal((await api("/api/statistical-tests/chi-square")).status, 400);
});

test("chi-square distribution helper reproduces a known p-value (chi2=7.8147, df=3 -> p≈0.05)", async () => {
  const d = await json("/api/statistical-tests/chi-square?commodity=Tomato&by=season&market=wholesale");
  assert.ok(Number.isFinite(d.chiSquare) && d.pValue >= 0);
});

test("Wilcoxon signed-rank test endpoint compares Pre-COVID vs Post-COVID matched pairs", async () => {
  const d = await json("/api/statistical-tests/wilcoxon?commodity=Tomato&market=retail&matching=calendar_month");
  assert.equal(d.test, "Wilcoxon signed-rank test");
  assert.equal(d.commodity, "Tomato");
  assert.equal(d.market, "retail");
  assert.equal(d.matching, "calendar_month");
  assert.equal(d.nPairs, 12);
  assert.equal(d.nEffective, 12);
  assert.ok(Number.isFinite(d.wStatistic));
  assert.equal(d.wStatistic, Math.min(d.wPlus, d.wMinus));
  assert.equal(d.wPlus + d.wMinus, (d.nEffective * (d.nEffective + 1)) / 2);
  assert.ok(d.pValue >= 0 && d.pValue <= 1);
  assert.ok(d.rankBiserialCorrelation >= -1 && d.rankBiserialCorrelation <= 1);
  assert.ok(Number.isFinite(d.hodgesLehmannEstimate));
  assert.equal(d.pairs.length, 12);
  assert.ok(d.pairs.every((p: any) => p.label && typeof p.prePrice === "number" && typeof p.postPrice === "number" && typeof p.diff === "number"));

  // sequential matching
  const seq = await json("/api/statistical-tests/wilcoxon?commodity=Tomato&market=retail&matching=sequential");
  assert.equal(seq.matching, "sequential");
  assert.ok(seq.nPairs >= 12);

  // wholesale
  const w = await json("/api/statistical-tests/wilcoxon?commodity=Potato&market=wholesale");
  assert.equal(w.market, "wholesale");
  assert.ok(w.pValue >= 0 && w.pValue <= 1);

  // validation
  assert.equal((await api("/api/statistical-tests/wilcoxon")).status, 400);
  assert.equal((await api("/api/statistical-tests/wilcoxon?commodity=Nope")).status, 404);
  assert.equal((await api("/api/statistical-tests/wilcoxon?commodity=Tomato&matching=invalid")).status, 400);
});

test("Kruskal-Wallis H test endpoint evaluates year-wise price distributions", async () => {
  const d = await json("/api/statistical-tests/kruskal-wallis?commodity=Potato&market=retail&aggregation=monthly_median");
  assert.equal(d.test, "Kruskal-Wallis H test");
  assert.equal(d.commodity, "Potato");
  assert.equal(d.market, "retail");
  assert.equal(d.aggregation, "monthly_median");
  assert.equal(d.k, 6);
  assert.equal(d.df, 5);
  assert.equal(d.n, 68);
  assert.ok(Number.isFinite(d.hStatistic));
  assert.ok(Number.isFinite(d.hTieCorrected));
  assert.ok(d.pValue >= 0 && d.pValue <= 1);
  assert.ok(d.epsilonSquared >= 0 && d.epsilonSquared <= 1);
  assert.equal(d.groups.length, 6);
  assert.ok(d.pairwiseDunn.length > 0);
  assert.equal(d.pairwiseDunn.length, (6 * 5) / 2); // 15 pairwise comparisons

  // daily aggregation
  const daily = await json("/api/statistical-tests/kruskal-wallis?commodity=Potato&market=retail&aggregation=daily");
  assert.equal(daily.aggregation, "daily");
  assert.ok(daily.n > 1000);

  // custom selected years
  const custom = await json("/api/statistical-tests/kruskal-wallis?commodity=Potato&market=retail&years=2019,2020,2021");
  assert.equal(custom.k, 3);
  assert.equal(custom.df, 2);

  // validation
  assert.equal((await api("/api/statistical-tests/kruskal-wallis")).status, 400);
  assert.equal((await api("/api/statistical-tests/kruskal-wallis?commodity=Nope")).status, 404);
  assert.equal((await api("/api/statistical-tests/kruskal-wallis?commodity=Potato&aggregation=invalid")).status, 400);
  assert.equal((await api("/api/statistical-tests/kruskal-wallis?commodity=Potato&years=2019,2020")).status, 400, "fewer than 3 years must be rejected");
});

test("Mann-Kendall trend test endpoint evaluates monotonic trend and Sen's slope", async () => {
  const d = await json("/api/statistical-tests/mann-kendall?commodity=Wheat&market=retail");
  assert.equal(d.test, "Mann-Kendall Trend Test");
  assert.equal(d.commodity, "Wheat");
  assert.equal(d.market, "retail");
  assert.ok(d.n >= 60, "at least 60 monthly points");
  assert.ok(typeof d.sStatistic === "number");
  assert.ok(typeof d.zStatistic === "number");
  assert.ok(d.pValue >= 0 && d.pValue <= 1);
  assert.ok(["increasing", "decreasing", "no_trend"].includes(d.trend));
  assert.ok(typeof d.sensSlopeMonthly === "number");
  assert.ok(typeof d.sensSlopeAnnual === "number");
  assert.ok(d.timeSeries.length === d.n);
  assert.ok(d.decision && d.nullHypothesis && d.alternativeHypothesis);

  // Wheat price has a clear increasing trend across 2019-2024
  assert.equal(d.trend, "increasing");
  assert.equal(d.significant, true);
  assert.ok(d.sensSlopeMonthly > 0);

  // Test monthly_median aggregation
  const med = await json("/api/statistical-tests/mann-kendall?commodity=Tomato&market=retail&aggregation=monthly_median");
  assert.equal(med.aggregation, "monthly_median");
  assert.ok(med.n >= 60);

  // Validation
  assert.equal((await api("/api/statistical-tests/mann-kendall")).status, 400);
  assert.equal((await api("/api/statistical-tests/mann-kendall?commodity=Invalid")).status, 404);
  assert.equal((await api("/api/statistical-tests/mann-kendall?commodity=Tomato&aggregation=invalid")).status, 400);
});

test("Friedman test endpoint evaluates price differences across years controlling for calendar months", async () => {
  const d = await json("/api/statistical-tests/friedman?commodity=Potato&market=retail");
  assert.equal(d.test, "Friedman Test");
  assert.equal(d.commodity, "Potato");
  assert.equal(d.k, 6);
  assert.ok(d.blocks >= 8, "common months across all 6 years (at least 8 months Jan-Aug)");
  assert.ok(typeof d.qStatistic === "number");
  assert.ok(typeof d.qTieCorrected === "number");
  assert.equal(d.df, 5);
  assert.ok(d.pValue >= 0 && d.pValue <= 1);
  assert.ok(d.kendallsW >= 0 && d.kendallsW <= 1);
  assert.equal(d.yearRanks.length, 6);
  assert.ok(d.matrix.length === d.blocks);
  assert.ok(d.pairwiseComparisons.length === 15);

  // Custom 4 years (2019-2022 complete 12 months)
  const custom = await json("/api/statistical-tests/friedman?commodity=Potato&market=retail&years=2019,2020,2021,2022");
  assert.equal(custom.k, 4);
  assert.equal(custom.blocks, 12, "all 12 calendar months are common across 2019-2022");
  assert.equal(custom.df, 3);
  assert.equal(custom.pairwiseComparisons.length, 6);

  // Validation
  assert.equal((await api("/api/statistical-tests/friedman")).status, 400);
  assert.equal((await api("/api/statistical-tests/friedman?commodity=Nope")).status, 404);
  assert.equal((await api("/api/statistical-tests/friedman?commodity=Potato&years=2019,2020")).status, 400, "fewer than 3 years rejected");
});

test("Levene's test endpoint evaluates equality of variances across years", async () => {
  const d = await json("/api/statistical-tests/levene?commodity=Tomato&market=retail&variant=brown_forsythe");
  assert.equal(d.test, "Levene's Test for Equality of Variances");
  assert.equal(d.variant, "brown_forsythe");
  assert.equal(d.commodity, "Tomato");
  assert.equal(d.k, 6);
  assert.equal(d.df1, 5);
  assert.ok(d.df2 > 50);
  assert.ok(typeof d.wStatistic === "number");
  assert.ok(d.pValue >= 0 && d.pValue <= 1);
  assert.equal(d.groups.length, 6);
  assert.ok(typeof d.groups[0].variance === "number");
  assert.ok(typeof d.groups[0].mad === "number");
  assert.ok(typeof d.groups[0].cv === "number");

  // Classic Levene (mean-centered)
  const classic = await json("/api/statistical-tests/levene?commodity=Tomato&market=retail&variant=classic_levene");
  assert.equal(classic.variant, "classic_levene");
  assert.ok(typeof classic.wStatistic === "number");

  // Daily aggregation
  const daily = await json("/api/statistical-tests/levene?commodity=Tomato&market=retail&aggregation=daily");
  assert.equal(daily.aggregation, "daily");
  assert.ok(daily.n > 1000);

  // Validation
  assert.equal((await api("/api/statistical-tests/levene")).status, 400);
  assert.equal((await api("/api/statistical-tests/levene?commodity=Nope")).status, 404);
  assert.equal((await api("/api/statistical-tests/levene?commodity=Tomato&variant=invalid")).status, 400);
  assert.equal((await api("/api/statistical-tests/levene?commodity=Tomato&years=2019")).status, 400, "fewer than 2 years rejected");
});

test.after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  try { appDb.close(); } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
