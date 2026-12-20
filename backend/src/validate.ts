import type { DatabaseSync } from "node:sqlite";

export class HttpError extends Error {
  public status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function parseDate(v: string | null | undefined, name: string): string | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  if (!DATE_RE.test(v)) throw new HttpError(400, `Invalid ${name}: expected YYYY-MM-DD.`);
  const d = new Date(v + "T00:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new HttpError(400, `Invalid ${name}: ${v} is not a real calendar date.`);
  return v;
}

export interface Filters { from?: string; to?: string }
export function parseRange(q: URLSearchParams): Filters {
  const from = parseDate(q.get("from"), "from");
  const to = parseDate(q.get("to"), "to");
  if (from && to && from > to) throw new HttpError(400, "Invalid date range: 'from' must not be after 'to'.");
  return { from, to };
}

export function parseMarket(q: URLSearchParams, def: "retail" | "wholesale" = "retail"): "retail" | "wholesale" {
  const m = q.get("market") ?? def;
  if (m !== "retail" && m !== "wholesale") throw new HttpError(400, "Invalid market: use 'retail' or 'wholesale'.");
  return m;
}

export class CommodityRegistry {
  private names: Set<string>;
  constructor(db: DatabaseSync) {
    const rows = db.prepare("SELECT commodity FROM retail_prices UNION SELECT commodity FROM wholesale_prices ORDER BY 1").all() as { commodity: string }[];
    this.names = new Set(rows.map((r) => r.commodity));
  }
  list() { return [...this.names]; }
  require(name: string | null | undefined, field = "commodity"): string {
    if (!name) throw new HttpError(400, `Missing required parameter: ${field}.`);
    if (!this.names.has(name)) throw new HttpError(404, `Unknown commodity '${name}'. Use /api/commodities for valid names.`);
    return name;
  }
  /** Optional: undefined or 'all' => undefined. */
  optional(name: string | null | undefined): string | undefined {
    if (!name || name === "all") return undefined;
    return this.require(name);
  }
  many(csv: string | null | undefined): string[] {
    if (!csv || csv === "all") return this.list();
    const parts = csv.split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) throw new HttpError(400, "No commodities supplied.");
    if (parts.length > 40) throw new HttpError(400, "Too many commodities.");
    return [...new Set(parts.map((p) => this.require(p, "commodities")))];
  }
}
