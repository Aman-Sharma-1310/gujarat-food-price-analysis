import { useState } from "react";
import { apiUrl, useApi, fmt, inr, int, pct, dateNice, monthLabel } from "../api";
import { Card, Empty, ErrorBox, Legend, N, Note, Segmented, Spinner, Table, COLORS } from "../ui";
import { BarChart, BoxPlotChart, LineChart, ScatterChart, type BoxGroup } from "../charts";

interface Props { commodity: string; from: string; to: string }
const YEAR_COLORS = ["#a7d9b5", "#6cc487", "#35a85f", "#1f8a4c", "#146c3c", "#0a4a28", "#d97706", "#0f766e"];
const range = (a?: string | null, b?: string | null) => `${dateNice(a)} – ${dateNice(b)}`;
/** Compact coverage label for table cells; the full month list stays in the tooltip. */
const shortCov = (x: any) => (!x.coverage ? "—" : x.coverage.includes(" of 12") ? `${x.monthsCovered} of 12` : x.coverage);
const monthRange = (a?: string | null, b?: string | null) => `${a ? monthLabel(a) : "—"} – ${b ? monthLabel(b) : "—"}`;

function State({ error, loading, data, stale }: { error: string | null; loading: boolean; data: any; stale?: boolean }) {
  if (error) return <ErrorBox message={error} />;
  if (!data || stale) return loading || stale ? <Spinner /> : null;
  return null;
}

// ============================================================== 1. SCATTER PLOT
export function ScatterSection({ commodity, from, to }: Props) {
  const { data: d, loading, error } = useApi<any>(apiUrl("/charts/scatter", { commodity, from, to }));
  const pending = error || !d || d.commodity !== commodity;
  if (pending) return <Card title="Retail vs wholesale scatter plot"><State error={error} loading={loading} data={d} stale={!!d && d.commodity !== commodity} /></Card>;
  const reg = d.regression;
  const caption = `n = ${int(d.n)} matched dates · ${range(d.dateRange.from, d.dateRange.to)} · Pearson r = ${fmt(d.correlation.r, 3)}`;
  return (
    <Card title={`Retail vs wholesale scatter plot — ${commodity}`} sub="Each point is one matched date: x = wholesale price (INR/kg, original INR/quintal ÷ 100), y = retail price (INR/kg)."
      right={<Legend items={[{ name: "Matched date", color: COLORS.retail }, ...(reg.shown ? [{ name: "Least-squares line", color: "#14532d" }] : []), { name: "Retail = wholesale", color: "#94a3b8" }]} />}>
      {d.n === 0 ? <Empty title="No matched observations" hint="No date in this range has both a valid retail and a valid wholesale price for this commodity." /> : (
        <>
          <ScatterChart points={d.points} line={reg.shown ? { slope: reg.slope, intercept: reg.intercept } : null} xLabel="Wholesale price (INR/kg)" yLabel="Retail price (INR/kg)" caption={caption} />
          <div className="row small" style={{ marginTop: 8, gap: 18 }}>
            <span>Pearson r = <b>{fmt(d.correlation.r, 3)}</b></span><span><N n={d.n} label="matched" /></span>
            {reg.shown && <span>R² = <b>{fmt(reg.rSquared, 3)}</b></span>}
            {d.equalPriceShare !== null && <span>Retail above wholesale on <b>{pct(d.equalPriceShare * 100, 1)}</b> of matched dates</span>}
          </div>
        </>
      )}
      <Note title="Observation unit and date matching">
        {d.observationUnit} {d.matching} The wholesale axis uses INR/kg (the original INR/quintal value ÷ 100); original values are unchanged in the database.
        {d.n > 0 && <> Not plotted: {int(d.disclosure.retailNotPlotted)} valid retail and {int(d.disclosure.wholesaleNotPlotted)} valid wholesale observations have no valid price in the other series on the same date, so they are not paired.</>}
      </Note>
      <Note title="Regression line">
        {reg.shown
          ? <>A least-squares line is shown: retail ≈ {fmt(reg.intercept, 2)} + {fmt(reg.slope, 3)} × wholesale (R² = {fmt(reg.rSquared, 3)}). It describes the average linear association; a slope of {fmt(reg.slope, 2)} means a ₹1/kg higher wholesale price goes with about ₹{fmt(reg.slope, 2)}/kg higher retail on average. It does not show that wholesale prices cause retail prices, and because daily prices trend over time, consecutive points are not independent.</>
          : <>No line is drawn. {reg.reason}</>}
        {" "}Rule used: {reg.rule}
      </Note>
      <Note title="Reading the plot">
        Points close to a straight, upward-sloping band indicate a strong positive linear relationship (Pearson r near +1). Points above the dashed line are dates where retail exceeded wholesale; the vertical distance to the line is that day’s gap. Correlation is association, not causation.
      </Note>
    </Card>
  );
}

// ================================================================= 2. BOX PLOT
type BoxMode = "market" | "retail" | "wholesale";
export function BoxPlotSection({ commodity, from, to }: Props) {
  const [mode, setMode] = useState<BoxMode>("market");
  const { data: d, loading, error } = useApi<any>(apiUrl("/charts/boxplot", { commodity, from, to, group: mode === "market" ? "market" : "year", market: mode === "market" ? undefined : mode }));
  const wanted = mode === "market" ? "market" : "year";
  const pending = error || !d || d.commodity !== commodity || d.group !== wanted;
  const seg = <Segmented value={mode} onChange={setMode} options={[{ value: "market", label: "Retail vs wholesale" }, { value: "retail", label: "Retail by year" }, { value: "wholesale", label: "Wholesale by year" }]} />;
  if (pending) return <Card title="Price distribution box plot" right={seg}><State error={error} loading={loading} data={d} stale={!!d} /></Card>;
  const groups: any[] = d.groups;
  const boxes: BoxGroup[] = groups.map((g) => ({
    label: d.group === "market" ? (g.key === "retail" ? "Retail" : "Wholesale") : g.label + (g.partial ? "*" : ""),
    n: g.n, min: g.min, q1: g.q1, median: g.median, q3: g.q3, whiskerLow: g.whiskerLow, whiskerHigh: g.whiskerHigh, outliers: g.outliers, outlierCount: g.outlierCount,
    color: d.group === "market" ? (g.key === "retail" ? COLORS.retail : COLORS.wholesale) : mode === "wholesale" ? COLORS.wholesale : COLORS.retail,
    note: g.partial ? `Partial year: ${g.coverage}` : undefined,
  }));
  const spans = groups.filter((g) => g.dateRange.from);
  const from0 = spans.map((g) => g.dateRange.from).sort()[0], to0 = spans.map((g) => g.dateRange.to).sort().reverse()[0];
  const nTxt = d.group === "market" ? groups.map((g) => `${g.key === "retail" ? "Retail" : "Wholesale"} n = ${int(g.n)}`).join(", ") : `total n = ${int(groups.reduce((a, g) => a + g.n, 0))} across ${groups.length} years`;
  const partial = groups.filter((g) => g.partial);
  return (
    <Card title={`Price distribution box plot — ${commodity}`} sub={d.group === "market" ? "Distribution of all valid prices in range, INR/kg (wholesale = INR/quintal ÷ 100)" : `${mode === "retail" ? "Retail" : "Wholesale"} price distribution by calendar year, INR/kg`} right={seg}>
      {groups.every((g) => g.n === 0) ? <Empty /> : (
        <>
          <BoxPlotChart groups={boxes} caption={`${nTxt} · ${range(from0, to0)} · outliers by the 1.5 × IQR rule`} />
          <div style={{ marginTop: 12 }}>
            <Table columns={[{ key: "label", label: d.group === "market" ? "Series" : "Year", render: (g) => g.label + (g.partial ? ` (${g.coverage}, partial)` : "") }, { key: "n", label: "n", render: (g) => int(g.n) },
              { key: "min", label: "Min", render: (g) => fmt(g.min) }, { key: "wl", label: "Lower whisker", render: (g) => fmt(g.whiskerLow) }, { key: "q1", label: "Q1", render: (g) => fmt(g.q1) }, { key: "median", label: "Median", render: (g) => fmt(g.median) },
              { key: "q3", label: "Q3", render: (g) => fmt(g.q3) }, { key: "wh", label: "Upper whisker", render: (g) => fmt(g.whiskerHigh) }, { key: "max", label: "Max", render: (g) => fmt(g.max) }, { key: "iqr", label: "IQR", render: (g) => fmt(g.iqr) },
              { key: "out", label: "Outliers", render: (g) => int(g.outlierCount) }]} rows={groups} />
          </div>
        </>
      )}
      <Note title="How to read a box plot">
        <b>Box:</b> from Q1 (25th percentile) to Q3 (75th percentile), so it contains the middle 50% of prices; its height is the IQR. <b>Thick line:</b> the median. <b>Whiskers:</b> reach the lowest and highest observation within 1.5 × IQR of the box. <b>Open circles:</b> outliers beyond the whiskers (each distinct price is drawn once; the table gives the full count). <b>n:</b> valid observations in each box. Quartiles use linear interpolation, as elsewhere in this app.
      </Note>
      <Note title="Interpretation">
        A taller box or longer whiskers mean more spread in prices. A median closer to one end of the box indicates skewness. Outliers are statistical, not necessarily errors: over 2019–2024 many reflect genuine price level changes. {partial.length ? `Years marked * are partial (${partial.map((g) => `${g.label}: ${g.coverage}`).join("; ")}), so they cover fewer months than other years.` : ""} Change the commodity with the selector above.
      </Note>
    </Card>
  );
}

// ======================================================= 3. SEASONAL BY YEAR
export function SeasonalByYearSection({ commodity, from, to }: Props) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [metric, setMetric] = useState<"price" | "index">("price");
  const [hidden, setHidden] = useState<string[]>([]);
  const { data: d, loading, error } = useApi<any>(apiUrl("/charts/seasonal-years", { commodity: commodity === "all" ? undefined : commodity, from, to, market }));
  const toggles = <div className="row"><Segmented value={market} onChange={setMarket} options={[{ value: "retail", label: "Retail" }, { value: "wholesale", label: "Wholesale" }]} /><Segmented value={metric} onChange={setMetric} options={[{ value: "price", label: "₹/kg" }, { value: "index", label: "Index" }]} /></div>;
  if (error || !d) return <Card title="Monthly seasonal pattern by year" right={toggles}><State error={error} loading={loading} data={d} /></Card>;
  const years: any[] = d.years;
  const shown = years.filter((y) => !hidden.includes(y.year));
  const colorOf = (y: string) => YEAR_COLORS[years.findIndex((x) => x.year === y) % YEAR_COLORS.length];
  const series = shown.map((y) => ({ name: y.year + (y.partial ? "*" : ""), color: colorOf(y.year), values: metric === "price" ? y.means : y.index }));
  if (metric === "price" && d.overall.some((o: any) => o.mean !== null)) series.push({ name: "All years (pooled)", color: "#64748b", values: d.overall.map((o: any) => o.mean), dashed: true } as any);
  const partial = years.filter((y) => y.partial);
  const caption = `n = ${int(d.n)} valid ${market} observations · ${monthRange(d.dateRange.from, d.dateRange.to)} · months without data are left blank, not estimated`;
  return (
    <Card title={`Monthly seasonal pattern by year — ${d.commodity}`} sub={metric === "price" ? "Average price for each calendar month (Jan–Dec), one line per year, INR/kg" : "Seasonal index: month average ÷ that year’s own average × 100 (100 = the year’s average level)"} right={toggles}>
      {!years.length ? <Empty /> : (
        <>
          <div className="chips" style={{ marginBottom: 8 }} role="group" aria-label="Years shown">
            {years.map((y) => { const on = !hidden.includes(y.year); return <button key={y.year} className={on ? "on" : ""} aria-pressed={on} onClick={() => setHidden(on ? [...hidden, y.year] : hidden.filter((h) => h !== y.year))}><i style={{ background: colorOf(y.year) }} />{y.year}{y.partial ? "*" : ""}</button>; })}
          </div>
          {shown.length ? <LineChart labels={d.months} series={series} decimals={metric === "price" ? 2 : 1} unit={metric === "price" ? "₹" : ""} baseline={metric === "index" ? 100 : undefined} caption={caption} /> : <Empty title="No years selected" hint="Select at least one year above." />}
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead><tr><th>Month</th>{years.map((y) => <th key={y.year}>{y.year}{y.partial ? "*" : ""}</th>)}{metric === "price" && <th>All years</th>}</tr></thead>
              <tbody>{d.months.map((m: string, i: number) => (
                <tr key={m}><td>{m}</td>{years.map((y) => { const v = metric === "price" ? y.means[i] : y.index[i]; return <td key={y.year} title={v === null ? "No valid observation" : `n = ${y.counts[i]}`}>{v === null ? "—" : fmt(v, metric === "price" ? 2 : 1)}</td>; })}{metric === "price" && <td>{d.overall[i].mean === null ? "—" : fmt(d.overall[i].mean, 2)}</td>}</tr>))}
              </tbody>
            </table>
          </div>
          <p className="small muted" style={{ marginBottom: 0 }}>“—” means no valid observation exists for that month; hover a value to see its n. {partial.length ? `Partial years (*): ${partial.map((y) => `${y.year} covers ${y.coverage}`).join("; ")}.` : ""} {d.gapMonths.length ? `Months inside the data period with no ${market} records: ${d.gapMonths.map(monthLabel).join(", ")}.` : ""}</p>
        </>
      )}
      <Note title="How to read this chart">
        Each line shows how prices move through the calendar year; where lines repeat the same shape, there is a seasonal pattern. In ₹/kg mode, lines also sit at different heights because prices changed from year to year (including general price rises), so compare heights with care. The index mode divides each month by its own year’s average, which removes that year-to-year level and makes the within-year pattern comparable. {commodity === "all" ? "“All commodities” is an unweighted average of observations, not a price index; choose one commodity for a cleaner seasonal reading. " : ""}Nothing is interpolated: a missing month is simply absent.
      </Note>
    </Card>
  );
}

// ========================================================== 4. YEAR-ON-YEAR
export function YoySection({ commodity, from, to }: Props) {
  const [basis, setBasis] = useState<"annual" | "lfl">("annual");
  const { data: d, loading, error } = useApi<any>(apiUrl("/charts/yoy", { commodity, from, to }));
  const seg = <Segmented value={basis} onChange={setBasis} options={[{ value: "annual", label: "Annual averages" }, { value: "lfl", label: "Like-for-like months" }]} />;
  if (error || !d || d.commodity !== commodity) return <Card title="Year-on-year price change" right={seg}><State error={error} loading={loading} data={d} stale={!!d && d.commodity !== commodity} /></Card>;
  const R: any[] = d.retail, W: any[] = d.wholesale;
  if (!R.length && !W.length) return <Card title={`Year-on-year price change — ${commodity}`} right={seg}><Empty /></Card>;
  const labels = R.map((r, i) => String(r.year) + (r.partial || W[i]?.partial ? "*" : ""));
  const val = (row: any) => (basis === "annual" ? row.yoyPct : row.likeForLike.pct);
  const nR = R.reduce((a, r) => a + r.n, 0), nW = W.reduce((a, r) => a + r.n, 0);
  const caption = `Retail n = ${int(nR)}, wholesale n = ${int(nW)} valid observations · ${R.length ? `${R[0].year}–${R[R.length - 1].year}` : ""} · * = partial year (fewer than 12 months with data)`;
  const partialTxt = (rows: any[]) => rows.filter((r) => r.partial).map((r) => `${r.year} (${r.coverage})`).join(", ");
  const missing = [...R.filter((r) => r.n === 0).map((r) => `retail ${r.year}`), ...W.filter((r) => r.n === 0).map((r) => `wholesale ${r.year}`)];
  const cell = (row: any, v: number | null, reason: string | null) => (v === null ? <span title={reason ?? "Not available"} className="muted">—</span> : <span style={{ color: v >= 0 ? "#b45309" : "#15803d", fontWeight: 600 }}>{v >= 0 ? "+" : ""}{fmt(v, 1)}%</span>);
  const rows = R.map((r, i) => ({ r, w: W[i] }));
  const side = (x: any) => ({ avg: x?.mean, n: x?.n ?? 0 });
  return (
    <Card title={`Year-on-year price change — ${commodity}`} sub={basis === "annual" ? "% change in the annual average price versus the previous calendar year" : "% change using only calendar months that have valid data in both years"} right={seg}>
      <Legend items={[{ name: "Retail", color: COLORS.retail }, { name: "Wholesale (INR/kg, ÷100)", color: COLORS.wholesale }]} />
      <BarChart labels={labels} unit="" suffix="%" decimals={1} baseline={0} caption={caption} series={[{ name: "Retail", color: COLORS.retail, values: R.map(val) }, { name: "Wholesale", color: COLORS.wholesale, values: W.map(val) }]} />
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table>
          <thead><tr><th>Year</th><th>Retail avg ₹/kg</th><th>n</th><th>Months</th><th>YoY</th><th>Like-for-like</th><th>Wholesale avg ₹/kg</th><th>n</th><th>Months</th><th>YoY</th><th>Like-for-like</th></tr></thead>
          <tbody>{rows.map(({ r, w }) => (
            <tr key={r.year}>
              <td>{r.year}{(r.partial || w?.partial) ? "*" : ""}</td>
              <td>{fmt(side(r).avg)}</td><td>{int(r.n)}</td><td title={r.coverage ?? ""}>{shortCov(r)}{r.partial && <span className="badge b-mod" style={{ marginLeft: 6 }}>partial</span>}</td>
              <td>{cell(r, r.yoyPct, r.yoyReason)}</td><td title={r.likeForLike.label ? `Months compared: ${r.likeForLike.label}` : ""}>{cell(r, r.likeForLike.pct, "No common months with the prior year")}{r.likeForLike.label && r.likeForLike.pct !== null && <span className="muted small"> ({r.likeForLike.label})</span>}</td>
              <td>{fmt(w?.mean)}</td><td>{int(w?.n ?? 0)}</td><td title={w?.coverage ?? ""}>{w ? shortCov(w) : "—"}{w?.partial && <span className="badge b-mod" style={{ marginLeft: 6 }}>partial</span>}</td>
              <td>{cell(w, w?.yoyPct ?? null, w?.yoyReason ?? null)}</td><td title={w?.likeForLike.label ? `Months compared: ${w.likeForLike.label}` : ""}>{cell(w, w?.likeForLike.pct ?? null, "No common months with the prior year")}{w?.likeForLike.label && w.likeForLike.pct !== null && <span className="muted small"> ({w.likeForLike.label})</span>}</td>
            </tr>))}
          </tbody>
        </table>
      </div>
      <Note title="Method and partial years">
        {d.method} A dash means no change can be calculated (no prior year, missing data in either year, or a zero prior-year average); hover it for the reason. {partialTxt(R) ? `Retail partial years: ${partialTxt(R)}. ` : ""}{partialTxt(W) ? `Wholesale partial years: ${partialTxt(W)}. ` : ""}
        <b>2024 contains January–August only</b> (the data end in August 2024), so its annual average is not a full-year figure and months differ in seasonal price level; use the like-for-like view for a fair comparison. {d.likeForLikeMethod}
        {missing.length ? ` Years with no valid data: ${missing.join(", ")} (shown as gaps, not as zero).` : ""} Wholesale has no records for April–July 2023, so its 2023 average and the changes into and out of 2023 rest on fewer months.
      </Note>
    </Card>
  );
}

// ======================================================== 5. GAP TREND
export function GapTrendSection({ commodity, from, to }: Props) {
  const { data: d, loading, error } = useApi<any>(apiUrl("/charts/gap-trend", { commodity: commodity === "all" ? undefined : commodity, from, to }));
  if (error || !d) return <Card title="Retail–wholesale price gap trend"><State error={error} loading={loading} data={d} /></Card>;
  const P: any[] = d.points, t = d.totals;
  if (!P.length) return <Card title="Retail–wholesale price gap trend"><Empty /></Card>;
  const labels = P.map((p) => monthLabel(p.month));
  const capBase = `n = ${int(t.matched)} matched dates (valid retail ${int(t.retailValid)}, valid wholesale ${int(t.wholesaleValid)}) · ${monthRange(d.dateRange.from, d.dateRange.to)}`;
  return (
    <div className="stack">
      <Card title={`Retail–wholesale price gap trend — ${d.commodity}`} sub="Monthly average retail and wholesale price on matched dates only, INR/kg (wholesale = INR/quintal ÷ 100)"
        right={<Legend items={[{ name: "Retail (matched dates)", color: COLORS.retail }, { name: "Wholesale (matched dates)", color: COLORS.wholesale }]} />}>
        <LineChart decimals={2} labels={labels} caption={`${capBase} · months with no matched pairs are left blank`} series={[{ name: "Retail", color: COLORS.retail, values: P.map((p) => p.retail) }, { name: "Wholesale", color: COLORS.wholesale, values: P.map((p) => p.wholesale) }]} />
      </Card>
      <Card title="Monthly retail − wholesale gap (INR/kg)" sub="Mean of (retail − wholesale) over matched dates in each month" right={<Legend items={[{ name: "Gap (INR/kg)", color: COLORS.gap }]} />}>
        <LineChart decimals={2} height={240} baseline={0} labels={labels} caption={`${capBase} · overall mean gap ₹${fmt(d.overallGap.inrPerKg, 2)}/kg (${fmt(d.overallGap.percentOfWholesale, 1)}% of wholesale)`} series={[{ name: "Gap (INR/kg)", color: COLORS.gap, values: P.map((p) => p.gap) }]} />
        <Note title="How the gap is calculated">
          {d.method} The gap is a descriptive difference between two reported price series; it is not a guaranteed trader margin and says nothing about cause. It differs slightly from the “Retail – wholesale gap” chart above, which subtracts the monthly averages of all valid observations of each series (including dates where only one price exists), whereas this one pairs prices on the same date.
        </Note>
      </Card>
      <Card title="Data coverage: matched, unmatched and missing" sub="What was used for the paired gap, and what was left out">
        <div className="grid g4" style={{ marginBottom: 12 }}>
          <div className="card stat"><div className="label">Matched dates used</div><div className="value">{int(t.matched)}</div><div className="sub">Both prices valid, same date</div></div>
          <div className="card stat"><div className="label">Valid retail, not paired</div><div className="value">{int(t.unmatchedRetail)}</div><div className="sub">of {int(t.retailValid)} valid retail</div></div>
          <div className="card stat"><div className="label">Valid wholesale, not paired</div><div className="value">{int(t.unmatchedWholesale)}</div><div className="sub">of {int(t.wholesaleValid)} valid wholesale</div></div>
          <div className="card stat"><div className="label">Months with no pairs</div><div className="value">{d.monthsWithoutMatchedPairs.length}</div><div className="sub">{d.monthsWithoutMatchedPairs.length ? d.monthsWithoutMatchedPairs.map(monthLabel).join(", ") : "None in the data period"}</div></div>
        </div>
        <Table maxHeight={320} columns={[{ key: "month", label: "Month", render: (p) => monthLabel(p.month) }, { key: "retail", label: "Retail ₹/kg", render: (p) => fmt(p.retail) }, { key: "wholesale", label: "Wholesale ₹/kg", render: (p) => fmt(p.wholesale) },
          { key: "gap", label: "Gap ₹/kg", render: (p) => fmt(p.gap) }, { key: "gapPct", label: "Gap % of wholesale", render: (p) => fmt(p.gapPct, 1) }, { key: "matched", label: "Matched n", render: (p) => int(p.matched) },
          { key: "retailValid", label: "Retail valid n", render: (p) => int(p.retailValid) }, { key: "wholesaleValid", label: "Wholesale valid n", render: (p) => int(p.wholesaleValid) },
          { key: "ur", label: "Retail unpaired", render: (p) => int(p.unmatchedRetail) }, { key: "uw", label: "Wholesale unpaired", render: (p) => int(p.unmatchedWholesale) }]} rows={P} />
        <Note title="Unmatched and missing data">{d.disclosure} Blank cells (“—”) mean no matched pair exists for that month; they are not zero and are not interpolated.</Note>
      </Card>
    </div>
  );
}
