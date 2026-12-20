import { useEffect, useMemo, useState } from "react";

export type Q = Record<string, string | number | boolean | undefined | null>;
export function qs(params: Q): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? "?" + s : "";
}
export const apiUrl = (path: string, params: Q = {}) => "/api" + path + qs(params);

export async function fetchJson<T = any>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  const ct = res.headers.get("content-type") ?? "";
  if (!ct.includes("json")) throw new Error(`Unexpected response from server (${res.status}).`);
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status}).`);
  return body as T;
}

export interface ApiState<T> { data: T | null; loading: boolean; error: string | null; }

/** Fetch a backend endpoint; pass null to skip. Re-fetches when the url changes. */
export function useApi<T = any>(url: string | null, reloadKey = 0): ApiState<T> {
  const [state, setState] = useState<ApiState<T>>({ data: null, loading: !!url, error: null });
  useEffect(() => {
    if (!url) { setState({ data: null, loading: false, error: null }); return; }
    const ctl = new AbortController();
    setState((s) => ({ data: s.data, loading: true, error: null }));
    fetchJson<T>(url, ctl.signal)
      .then((data) => setState({ data, loading: false, error: null }))
      .catch((e: Error) => { if (e.name !== "AbortError") setState({ data: null, loading: false, error: e.message || "Network error" }); });
    return () => ctl.abort();
  }, [url, reloadKey]);
  return state;
}

export interface CommodityInfo { name: string; retail: any; wholesale: any }
export function useCommodities() {
  const s = useApi<{ count: number; commodities: CommodityInfo[] }>(apiUrl("/commodities"));
  const names = useMemo(() => s.data?.commodities.map((c) => c.name) ?? [], [s.data]);
  return { ...s, names };
}

// formatting helpers
export const fmt = (v: number | null | undefined, d = 2) =>
  v === null || v === undefined || Number.isNaN(v) ? "—" : v.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
export const inr = (v: number | null | undefined, d = 2) => (v === null || v === undefined ? "—" : "₹" + fmt(v, d));
export const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "—" : fmt(v, d) + "%");
export const int = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("en-IN"));
export const monthLabel = (ym: string) => {
  const [y, m] = ym.split("-");
  return m ? ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1] + " " + y : ym;
};
export const dateNice = (d: string | null | undefined) => {
  if (!d) return "—";
  const [y, m, dd] = d.split("-");
  return `${dd} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]} ${y}`;
};

const MONTHS_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthYearFull = (d: string | null | undefined) => {
  if (!d) return "—";
  const [y, m] = d.split("-");
  return `${MONTHS_FULL[Number(m) - 1]} ${y}`;
};

/** Coverage facts derived from the database via /api/commodities (no hardcoded counts or dates). */
export function useCoverage() {
  const { data } = useApi<{ count: number; commodities: CommodityInfo[] }>(apiUrl("/commodities"));
  if (!data) return null;
  const dates = data.commodities.flatMap((c) => [c.retail.from, c.wholesale.from, c.retail.to, c.wholesale.to]).filter(Boolean) as string[];
  const sorted = [...dates].sort();
  const from = sorted[0], to = sorted[sorted.length - 1];
  return {
    count: data.count, from, to,
    statement: `Historical retail and wholesale food-price analysis across ${data.count} commodities in Gujarat, India (${monthYearFull(from)} – ${monthYearFull(to)}).`,
    detail: "State-level data only (no district-level observations). Historical records, not live prices.",
  };
}
