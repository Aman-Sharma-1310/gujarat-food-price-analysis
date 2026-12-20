import type { ReactNode } from "react";
import { fmt, int } from "./api";

export const COLORS = { retail: "#16a34a", wholesale: "#0f766e", gap: "#d97706", grey: "#94a3b8", blue: "#2563eb" };

export function Spinner({ label = "Loading data…" }: { label?: string }) {
  return <div className="center" role="status"><div className="spinner" /><div>{label}</div></div>;
}
export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error" role="alert">
      <b>Something went wrong.</b> {message}
      {onRetry && <div style={{ marginTop: 8 }}><button className="btn secondary" onClick={onRetry}>Try again</button></div>}
    </div>
  );
}
export function Empty({ title = "No data for this selection", hint = "Try widening the date range or choosing another commodity. Data covers Jan 2019 – Aug 2024." }: { title?: string; hint?: string }) {
  return <div className="center empty"><div style={{ fontSize: 28 }}>🌾</div><b style={{ color: "var(--ink)" }}>{title}</b><div>{hint}</div></div>;
}
export function Card({ title, sub, right, children, className = "" }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={"card " + className}>
      {(title || right) && (
        <div className="card-head">
          <div>{title && <h2>{title}</h2>}{sub && <div className="card-sub">{sub}</div>}</div>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}
export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return <div className="card stat"><div className="label">{label}</div><div className="value">{value}</div>{sub && <div className="sub">{sub}</div>}</div>;
}
export function PageHead({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return <div className="page-head"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{right}</div>;
}
export function Banner({ children }: { children: ReactNode }) {
  return <div className="banner"><span className="dot" />{children}</div>;
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  const id = "f-" + label.replace(/\W+/g, "-").toLowerCase();
  return <div className="field"><label htmlFor={id}>{label}</label>{children}</div>;
}
export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return <div className="seg" role="group">{options.map((o) => <button key={o.value} className={o.value === value ? "active" : ""} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>)}</div>;
}
export function Tabs<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return <div className="tabs" role="tablist">{options.map((o) => <button key={o.value} role="tab" aria-selected={o.value === value} className={o.value === value ? "active" : ""} onClick={() => onChange(o.value)}>{o.label}</button>)}</div>;
}
export function Legend({ items }: { items: { name: string; color: string }[] }) {
  return <div className="legend">{items.map((i) => <span key={i.name}><i style={{ background: i.color }} />{i.name}</span>)}</div>;
}
export function VolBadge({ level }: { level: string | null | undefined }) {
  if (!level) return <span className="muted">—</span>;
  return <span className={"badge " + (level === "Low" ? "b-low" : level === "Moderate" ? "b-mod" : "b-high")}>{level}</span>;
}

export function DateFilters({ commodity, onCommodity, names, from, to, onFrom, onTo, allOption, min = "2019-01-01", max = "2024-08-31", extra }: {
  commodity?: string; onCommodity?: (v: string) => void; names?: string[]; from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void;
  allOption?: boolean; min?: string; max?: string; extra?: ReactNode;
}) {
  return (
    <div className="filters no-print">
      {onCommodity && (
        <Field label="Commodity">
          <select id="f-commodity" value={commodity} onChange={(e: { target: { value: string } }) => onCommodity(e.target.value)}>
            {allOption && <option value="all">All commodities (average)</option>}
            {(names ?? []).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </Field>
      )}
      <Field label="From"><input id="f-from" type="date" min={min} max={max} value={from} onChange={(e: { target: { value: string } }) => onFrom(e.target.value)} /></Field>
      <Field label="To"><input id="f-to" type="date" min={min} max={max} value={to} onChange={(e: { target: { value: string } }) => onTo(e.target.value)} /></Field>
      <button className="btn secondary" onClick={() => { onFrom(""); onTo(""); }}>Reset dates</button>
      {extra}
      {from && to && from > to && <span className="badge b-bad">“From” is after “To”</span>}
    </div>
  );
}

export function HBars({ rows, format = (v: number) => fmt(v), color = COLORS.retail, max }: {
  rows: { name: string; value: number | null; color?: string; badge?: ReactNode }[]; format?: (v: number) => string; color?: string; max?: number;
}) {
  const m = max ?? Math.max(...rows.map((r) => r.value ?? 0), 1);
  return (
    <div>
      {rows.map((r) => (
        <div className="hbar" key={r.name}>
          <div className="name" title={r.name}>{r.name}</div>
          <div className="track"><div className="fill" style={{ width: `${((r.value ?? 0) / m) * 100}%`, background: r.color ?? color }} /></div>
          <div className="val">{r.value === null ? "—" : format(r.value)}</div>
        </div>
      ))}
    </div>
  );
}

export function Table({ columns, rows, maxHeight, empty }: {
  columns: { key: string; label: string; render?: (row: any) => ReactNode; align?: "left" | "right" }[]; rows: any[]; maxHeight?: number; empty?: string;
}) {
  if (!rows.length) return <Empty title={empty ?? "No rows"} hint="Nothing matches the current filters." />;
  return (
    <div className="table-wrap" style={maxHeight ? { maxHeight } : undefined}>
      <table>
        <thead><tr>{columns.map((c) => <th key={c.key} style={c.align ? { textAlign: c.align } : undefined}>{c.label}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{columns.map((c) => <td key={c.key} style={c.align ? { textAlign: c.align } : undefined}>{c.render ? c.render(r) : r[c.key]}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** Short explanatory note shown beneath a statistical result. */
export function Note({ title, children }: { title: string; children: ReactNode }) {
  return <div className="note"><div className="note-title">{title}</div><div>{children}</div></div>;
}

/** "n = 2,025" sample-size tag. */
export function N({ n, label }: { n: number | null | undefined; label?: string }) {
  return <span className="n-tag">{label ? label + " " : ""}n = {int(n ?? 0)}</span>;
}

const cap = (t: string | null | undefined) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : "—");

/** Correlation result with method, sample size, interpretation and a plain-language guide. */
export function CorrelationPanel({ c, subject }: { c: { r: number | null; n: number; method: string; strength: string | null; direction: string | null; interpretation: string }; subject?: string }) {
  const tone = c.r === null ? "b-mod" : Math.abs(c.r) >= 0.7 ? "b-ok" : Math.abs(c.r) >= 0.4 ? "b-mod" : "b-bad";
  return (
    <div className="stack">
      <div className="grid g3">
        <div className="card stat"><div className="label">Correlation coefficient (r)</div><div className="value">{fmt(c.r, 3)}</div><div className="sub">Ranges from −1 to +1</div></div>
        <div className="card stat"><div className="label">Method</div><div className="value" style={{ fontSize: 16 }}>Pearson</div><div className="sub">{c.method}</div></div>
        <div className="card stat"><div className="label">Matched observations</div><div className="value">{int(c.n)}</div><div className="sub">Dates with both a retail and a wholesale price</div></div>
      </div>
      <div><span className={"badge " + tone}>{cap(c.strength)}{c.direction ? ` ${c.direction}` : ""}</span>{subject && <span className="muted small"> · {subject}</span>}</div>
      <p style={{ margin: 0 }}>{c.interpretation}</p>
      <div className="note">
        <div className="note-title">How to read a correlation coefficient</div>
        <ul className="interp small">
          <li><b>Positive (r &gt; 0):</b> retail and wholesale prices tend to rise and fall together.</li>
          <li><b>Negative (r &lt; 0):</b> when one tends to rise, the other tends to fall.</li>
          <li><b>Strong (|r| ≥ 0.7):</b> points lie close to a straight line; <b>very strong</b> is |r| ≥ 0.9.</li>
          <li><b>Weak or near zero (|r| &lt; 0.4, especially &lt; 0.2):</b> little linear relationship between the two series.</li>
          <li><b>Not causation:</b> correlation shows association only. It does not prove that a change in one price causes a change in the other, and it can be inflated when both series simply trend upward over time.</li>
        </ul>
      </div>
    </div>
  );
}
