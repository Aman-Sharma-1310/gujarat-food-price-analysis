import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, DB_PATH, initDatabase } from "./db.ts";
import { HttpError, CommodityRegistry, parseRange, parseMarket } from "./validate.ts";
import * as Q from "./queries.ts";
import * as C from "./charts.ts";
import * as H from "./hypothesis.ts";

const PUBLIC_DIR = process.env.PUBLIC_DIR ?? path.join(APP_ROOT, "dist", "public");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".map": "application/json",
};

export function createApp() {
  const { db, report: seedReport } = initDatabase();
  const registry = new CommodityRegistry(db);

  type Handler = (q: URLSearchParams, params: string[]) => unknown | { __raw: true; body: string; type: string; filename?: string };
  const routes: { re: RegExp; h: Handler }[] = [];
  const get = (pattern: string, h: Handler) => routes.push({ re: new RegExp("^" + pattern + "$"), h });

  get("/api/health", () => ({ status: "ok", database: DB_PATH, seed: seedReport, time: new Date().toISOString() }));
  get("/api/overview", () => Q.overview(db));
  get("/api/commodities", () => ({ count: registry.list().length, commodities: Q.listCommodities(db) }));
  get("/api/commodities/([^/]+)/analysis", (q, [name]) => Q.commodityAnalysis(db, registry.require(decodeURIComponent(name)), parseRange(q)));
  get("/api/trends", (q) => {
    const g = (q.get("granularity") ?? "monthly") as Q.Granularity;
    if (!Q.GRANULARITIES.includes(g)) throw new HttpError(400, `Invalid granularity. Use one of: ${Q.GRANULARITIES.join(", ")}.`);
    return Q.trends(db, { commodity: registry.optional(q.get("commodity")), f: parseRange(q), granularity: g });
  });
  get("/api/statistics", (q) => Q.statistics(db, registry.require(q.get("commodity")), parseRange(q)));
  get("/api/statistics/correlations", (q) => Q.allCorrelations(db, parseRange(q)));
  get("/api/statistical-tests/paired-t", (q) => H.pairedTTest(db, registry.require(q.get("commodity")), parseRange(q)));
  get("/api/statistical-tests/anova", (q) => H.seasonalAnova(db, registry.require(q.get("commodity")), parseRange(q), parseMarket(q)));
  get("/api/statistical-tests/two-sample-t", (q) => {
    const c = registry.require(q.get("commodity")), m = parseMarket(q), years = H.availableYears(db, c, m);
    const yA = q.get("yearA") ? Number(q.get("yearA")) : years[0], yB = q.get("yearB") ? Number(q.get("yearB")) : years[years.length - 1];
    return { ...H.twoSampleTTest(db, c, m, yA, yB), availableYears: years };
  });
  get("/api/statistical-tests/chi-square", (q) => H.chiSquareIndependence(db, registry.require(q.get("commodity")), parseRange(q), parseMarket(q), (q.get("by") ?? "season") as "season" | "year"));
  get("/api/statistical-tests/wilcoxon", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const matching = (q.get("matching") ?? "calendar_month") as "calendar_month" | "sequential";
    const preFrom = q.get("preFrom") ?? "2019-01-01";
    const preTo = q.get("preTo") ?? "2020-02-29";
    const postFrom = q.get("postFrom") ?? "2020-03-01";
    const postTo = q.get("postTo") ?? "2021-12-31";
    return H.wilcoxonSignedRankTest(db, commodity, market, matching, preFrom, preTo, postFrom, postTo);
  });
  get("/api/statistical-tests/kruskal-wallis", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const aggregation = (q.get("aggregation") ?? "monthly_median") as "monthly_median" | "monthly_mean" | "daily";
    const yearsParam = q.get("years");
    const years = yearsParam ? yearsParam.split(",").map(Number).filter(n => Number.isInteger(n)) : undefined;
    return H.kruskalWallisTest(db, commodity, market, aggregation, years);
  });
  get("/api/statistical-tests/mann-kendall", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const aggregation = (q.get("aggregation") ?? "monthly_mean") as "monthly_mean" | "monthly_median";
    const f = parseRange(q);
    return H.mannKendallTrendTest(db, commodity, market, aggregation, f);
  });
  get("/api/statistical-tests/friedman", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const aggregation = (q.get("aggregation") ?? "monthly_mean") as "monthly_mean" | "monthly_median";
    const yearsParam = q.get("years");
    const years = yearsParam ? yearsParam.split(",").map(Number).filter(n => Number.isInteger(n)) : undefined;
    return H.friedmanTest(db, commodity, market, aggregation, years);
  });
  get("/api/statistical-tests/levene", (q) => {
    const commodity = registry.require(q.get("commodity"));
    const market = parseMarket(q);
    const variant = (q.get("variant") ?? "brown_forsythe") as "brown_forsythe" | "classic_levene";
    const aggregation = (q.get("aggregation") ?? "monthly_mean") as "monthly_mean" | "monthly_median" | "daily";
    const yearsParam = q.get("years");
    const years = yearsParam ? yearsParam.split(",").map(Number).filter(n => Number.isInteger(n)) : undefined;
    return H.leveneTest(db, commodity, market, variant, aggregation, years);
  });
  get("/api/volatility", (q) => Q.volatilityRanking(db, parseRange(q), parseMarket(q)));
  get("/api/outliers", (q) => {
    const k = Number(q.get("k") ?? 1.5);
    if (![1.5, 3].includes(k)) throw new HttpError(400, "Invalid k: use 1.5 (standard) or 3 (extreme).");
    return Q.outliers(db, parseRange(q), parseMarket(q), k, registry.optional(q.get("commodity")));
  });
  get("/api/charts/scatter", (q) => C.scatter(db, registry.require(q.get("commodity")), parseRange(q)));
  get("/api/charts/boxplot", (q) => {
    const g = q.get("group") ?? "market";
    if (g !== "market" && g !== "year") throw new HttpError(400, "Invalid group: use 'market' or 'year'.");
    return C.boxplot(db, registry.require(q.get("commodity")), parseRange(q), g, parseMarket(q));
  });
  get("/api/charts/seasonal-years", (q) => C.seasonalByYear(db, registry.optional(q.get("commodity")), parseRange(q), parseMarket(q)));
  get("/api/charts/yoy", (q) => C.yearOnYear(db, registry.require(q.get("commodity")), parseRange(q)));
  get("/api/charts/gap-trend", (q) => C.gapTrend(db, registry.optional(q.get("commodity")), parseRange(q)));
  get("/api/reports", (q) => Q.report(db, registry.many(q.get("commodities")), parseRange(q)));

  const download = (body: string, type: string, filename: string) => ({ __raw: true as const, body, type, filename });
  get("/api/export/csv", (q) => {
    const names = registry.many(q.get("commodities")), f = parseRange(q);
    const dataset = q.get("dataset") ?? "records";
    const stamp = `${f.from ?? "start"}_${f.to ?? "end"}`;
    if (dataset === "records") return download(Q.toCsv(Q.recordRows(db, names, f), ["market", "date", "state", "commodity", "original_price", "original_unit", "price_inr_per_kg", "duplicate_date_commodity_flag"]), "text/csv; charset=utf-8", `gujarat_price_records_${stamp}.csv`);
    if (dataset === "summary") return download(Q.toCsv(Q.summaryRows(Q.report(db, names, f))), "text/csv; charset=utf-8", `gujarat_price_summary_${stamp}.csv`);
    if (dataset === "monthly") return download(Q.toCsv(Q.report(db, names, f).monthly), "text/csv; charset=utf-8", `gujarat_price_monthly_${stamp}.csv`);
    throw new HttpError(400, "Invalid dataset: use records, summary or monthly.");
  });
  get("/api/export/json", (q) => {
    const names = registry.many(q.get("commodities")), f = parseRange(q);
    const rep: any = Q.report(db, names, f);
    if (q.get("includeRecords") === "true") rep.records = Q.recordRows(db, names, f);
    return download(JSON.stringify(rep, null, 2), "application/json; charset=utf-8", `gujarat_price_report_${f.from ?? "start"}_${f.to ?? "end"}.json`);
  });

  function sendJson(res: http.ServerResponse, status: number, body: unknown) {
    const s = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(s);
  }

  function serveStatic(pathname: string, res: http.ServerResponse) {
    let rel = decodeURIComponent(pathname);
    if (rel === "/") rel = "/index.html";
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end("Forbidden"); return; }
    let target = file;
    if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) target = path.join(PUBLIC_DIR, "index.html");
    if (!fs.existsSync(target)) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Frontend not built. Run: npm run build"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(target)] ?? "application/octet-stream", "Cache-Control": target.endsWith(".html") ? "no-cache" : "public, max-age=3600" });
    fs.createReadStream(target).pipe(res);
  }

  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        if (req.method !== "GET") throw new HttpError(405, "Only GET is supported.");
        for (const r of routes) {
          const m = r.re.exec(url.pathname);
          if (!m) continue;
          const out: any = r.h(url.searchParams, m.slice(1));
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
      else { console.error(e); sendJson(res, 500, { error: "Internal server error." }); }
    }
  });
  return { server, db, seedReport };
}

const isMain = process.argv[1] && /server\.m?js$|server\.ts$/.test(process.argv[1]);
if (isMain) {
  const port = Number(process.env.PORT ?? 3000);
  const { server, seedReport } = createApp();
  server.listen(port, () => {
    console.log(`[db] ${DB_PATH}`);
    console.log(`[db] ${seedReport.reason} counts=${JSON.stringify(seedReport.counts)}`);
    console.log(`Gujarat Food Price Analysis running at http://localhost:${port}`);
  });
}
