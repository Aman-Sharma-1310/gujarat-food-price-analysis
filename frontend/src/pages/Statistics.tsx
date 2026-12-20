import { useEffect, useState } from "react";
import { apiUrl, useApi, useCommodities, fmt, inr, int, pct } from "../api";
import { Card, CorrelationPanel, DateFilters, Empty, ErrorBox, HBars, Legend, N, Note, PageHead, Segmented, Spinner, Table, Tabs, VolBadge, COLORS } from "../ui";
import { BarChart } from "../charts";
import { BoxPlotSection, ScatterSection, YoySection } from "./ExtraCharts";

type Tab = "desc" | "rw" | "box" | "outliers" | "vol" | "periods";
const LV_COLOR: Record<string, string> = { Low: "#16a34a", Moderate: "#f59e0b", High: "#dc2626" };

export default function Statistics() {
  const { names } = useCommodities();
  const [commodity, setCommodity] = useState("");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [tab, setTab] = useState<Tab>("desc");
  useEffect(() => { if (!commodity && names.length) setCommodity(names[0]); }, [names]);
  const bad = !!(from && to && from > to);
  return (
    <div className="stack">
      <PageHead title="Statistical Analysis" subtitle="Descriptive statistics, correlation, outliers and volatility, computed from the stored records." />
      <DateFilters commodity={commodity} onCommodity={setCommodity} names={names} from={from} to={to} onFrom={setFrom} onTo={setTo} />
      <Tabs value={tab} onChange={setTab} options={[{ value: "desc", label: "Descriptive" }, { value: "rw", label: "Retail vs Wholesale" }, { value: "box", label: "Box plot" }, { value: "outliers", label: "Outliers (IQR)" }, { value: "vol", label: "Volatility ranking" }, { value: "periods", label: "Monthly & yearly" }]} />
      {bad ? <ErrorBox message="The start date is after the end date." /> : !commodity ? <Spinner /> : (
        <>
          {(tab === "desc" || tab === "rw" || tab === "periods") && <StatsBlock tab={tab} commodity={commodity} from={from} to={to} />}
          {tab === "rw" && <ScatterSection commodity={commodity} from={from} to={to} />}
          {tab === "rw" && <Correlations from={from} to={to} />}
          {tab === "box" && <BoxPlotSection commodity={commodity} from={from} to={to} />}
          {tab === "periods" && <YoySection commodity={commodity} from={from} to={to} />}
          {tab === "outliers" && <Outliers commodity={commodity} from={from} to={to} />}
          {tab === "vol" && <Volatility from={from} to={to} />}
        </>
      )}
    </div>
  );
}

const STAT_ROWS: [string, string, number][] = [
  ["Count", "count", 0], ["Mean", "mean", 2], ["Median", "median", 2], ["Mode", "mode", 2], ["Minimum", "min", 2], ["Maximum", "max", 2], ["Range", "range", 2],
  ["Variance", "variance", 2], ["Standard deviation", "stdDev", 2], ["Q1 (25th percentile)", "q1", 2], ["Q3 (75th percentile)", "q3", 2], ["Interquartile range (IQR)", "iqr", 2],
  ["Coefficient of variation (%)", "cv", 2], ["Skewness", "skewness", 3], ["Excess kurtosis", "kurtosis", 3],
];

function StatsBlock({ tab, commodity, from, to }: { tab: Tab; commodity: string; from: string; to: string }) {
  const { data: d, loading, error } = useApi<any>(apiUrl("/statistics", { commodity, from, to }));
  if (error) return <ErrorBox message={error} />;
  if (loading && !d) return <Spinner />;
  if (!d) return null;
  if (!d.retail.count && !d.wholesale.count) return <Empty />;
  const val = (s: any, key: string, dec: number) => key === "mode" ? (s.modeMeaningful ? `${fmt(s.mode, 2)} (×${s.modeCount})` : "not meaningful") : key === "count" ? int(s.count) : fmt(s[key], dec);
  if (tab === "desc") return (
    <div className="grid g2" style={{ alignItems: "start" }}>
      <Card title={`Descriptive statistics — ${commodity}`} sub="Sample variance and standard deviation (n−1); skewness and kurtosis use population moments (kurtosis is excess, normal = 0).">
        <Table columns={[{ key: "l", label: "Statistic" }, { key: "r", label: "Retail (INR/kg)" }, { key: "w", label: "Wholesale (INR/kg)" }]}
          rows={STAT_ROWS.map(([l, k, dec]) => ({ l, r: val(d.retail, k, dec), w: val(d.wholesale, k, dec) }))} />
        <p className="small muted">Wholesale original unit INR/quintal: mean {fmt(d.wholesaleOriginal.mean, 0)}, min {fmt(d.wholesaleOriginal.min, 0)}, max {fmt(d.wholesaleOriginal.max, 0)}. Sample sizes: retail <N n={d.retail.count} />, wholesale <N n={d.wholesale.count} />.</p>
        {d.retail.count > 0 && (
          <>
            <Note title="Standard deviation">
              Retail standard deviation is {inr(d.retail.stdDev)}/kg around a mean of {inr(d.retail.mean)}/kg (<N n={d.retail.count} />): prices typically sit about that far from the average. A higher standard deviation means prices vary more widely; a lower one means they stay close to the mean. It is in rupees, so it cannot be compared directly across commodities with different price levels. Use the CV for that.
            </Note>
            <Note title="Coefficient of variation (CV)">
              CV = standard deviation ÷ mean × 100, a measure of <i>relative</i> variability. Here retail CV is {fmt(d.retail.cv, 1)}% ({d.volatility.level} volatility). Bands: <b>Low</b> below 10%, <b>Moderate</b> 10% to below 25%, <b>High</b> 25% or above. Because the data span 2019–2024, historical CV also reflects long-term price changes (for example general price inflation), not only short-term fluctuation.
            </Note>
          </>
        )}
      </Card>
      <Card title="Interpretation" sub="Plain-language reading of the results above">
        <ul className="interp">{d.interpretations.map((t: string, i: number) => <li key={i}>{t}</li>)}</ul>
      </Card>
    </div>
  );
  if (tab === "rw") {
    const p = d.difference.paired;
    return (
      <div className="grid g2" style={{ alignItems: "start" }}>
        <Card title={`Retail vs wholesale correlation — ${commodity}`} sub="Matched dates only: days with both a retail and a wholesale price (matched comparison, complete pairs)">
          <CorrelationPanel c={p.correlation} subject={`Mean gap ${inr(p.meanGapInrPerKg)}/kg (${pct(p.meanGapPercentOfWholesale)} of wholesale); retail higher on ${pct((p.retailHigherShare ?? 0) * 100, 0)} of matched dates`} />
        </Card>
        <Card title="Difference of means"><p style={{ marginTop: 0 }}>Retail mean {inr(d.retail.mean)}/kg (<N n={d.retail.count} />) vs wholesale mean {inr(d.wholesale.mean)}/kg (<N n={d.wholesale.count} />; {inr(d.wholesaleOriginal.mean, 0)}/quintal original) → difference {inr(d.difference.meanRetailMinusMeanWholesaleInrPerKg)}/kg.</p><p className="small muted">The difference of means uses all valid observations in range; the correlation above uses only matched dates, so the two sample sizes differ.</p></Card>
      </div>
    );
  }
  // periods
  return (
    <div className="stack">
      <Card title={`Yearly comparison — ${commodity}`} sub="Mean price by calendar year (2024 = Jan–Aug), INR/kg" right={<Legend items={[{ name: "Retail", color: COLORS.retail }, { name: "Wholesale", color: COLORS.wholesale }]} />}>
        <BarChart decimals={2} labels={d.yearly.map((y: any) => y.period)} series={[{ name: "Retail", color: COLORS.retail, values: d.yearly.map((y: any) => y.retail.mean) }, { name: "Wholesale", color: COLORS.wholesale, values: d.yearly.map((y: any) => y.wholesale.mean) }]} height={240} />
        <Table columns={[{ key: "period", label: "Year" }, { key: "rm", label: "Retail mean", render: (y) => fmt(y.retail.mean) }, { key: "rmed", label: "Retail median", render: (y) => fmt(y.retail.median) }, { key: "rsd", label: "Retail SD", render: (y) => fmt(y.retail.stdDev) },
          { key: "rcv", label: "Retail CV%", render: (y) => fmt(y.retail.cv, 1) }, { key: "ry", label: "Retail YoY", render: (y) => (y.retailYoYPct === null ? "—" : (y.retailYoYPct >= 0 ? "+" : "") + fmt(y.retailYoYPct, 1) + "%") },
          { key: "rn", label: "Retail n", render: (y) => int(y.retail.n) }, { key: "wm", label: "Wholesale mean", render: (y) => fmt(y.wholesale.mean) }, { key: "wcv", label: "Wholesale CV%", render: (y) => fmt(y.wholesale.cv, 1) }, { key: "wn", label: "Wholesale n", render: (y) => int(y.wholesale.n) }, { key: "g", label: "Gap %", render: (y) => fmt(y.gapPct, 1) }]} rows={d.yearly} />
      </Card>
      <Card title="Monthly comparison (calendar month, all years pooled)" sub="Mean price for each month of the year, INR/kg">
        <BarChart decimals={2} labels={d.monthOfYear.map((m: any) => m.label)} series={[{ name: "Retail", color: COLORS.retail, values: d.monthOfYear.map((m: any) => m.retail.mean) }, { name: "Wholesale", color: COLORS.wholesale, values: d.monthOfYear.map((m: any) => m.wholesale.mean) }]} height={240} />
        <Table columns={[{ key: "label", label: "Month" }, { key: "rm", label: "Retail mean", render: (m) => fmt(m.retail.mean) }, { key: "rsd", label: "Retail SD", render: (m) => fmt(m.retail.stdDev) }, { key: "rmin", label: "Retail min", render: (m) => fmt(m.retail.min) }, { key: "rmax", label: "Retail max", render: (m) => fmt(m.retail.max) },
          { key: "rn", label: "Retail n", render: (m) => int(m.retail.n) }, { key: "wm", label: "Wholesale mean", render: (m) => fmt(m.wholesale.mean) }, { key: "wn", label: "Wholesale n", render: (m) => int(m.wholesale.n) }, { key: "gp", label: "Gap %", render: (m) => fmt(m.gapPct, 1) }]} rows={d.monthOfYear} />
      </Card>
    </div>
  );
}

function Correlations({ from, to }: { from: string; to: string }) {
  const { data: d, loading, error } = useApi<any>(apiUrl("/statistics/correlations", { from, to }));
  return (
    <Card title="Retail–wholesale correlation, all commodities" sub={d ? `${d.method}. ${d.description}` : undefined}>
      {error ? <ErrorBox message={error} /> : loading && !d ? <Spinner /> : d && d.rows.length ? (
        <div className="stack">
          <HBars rows={d.rows.map((r: any) => ({ name: r.commodity, value: r.r }))} max={1} format={(v) => fmt(v, 3)} />
          <Table columns={[{ key: "commodity", label: "Commodity" }, { key: "r", label: "Pearson r", render: (r) => fmt(r.r, 3) }, { key: "strength", label: "Strength", render: (r) => `${r.strength ?? "—"} ${r.direction ?? ""}` }, { key: "n", label: "Matched n", render: (r) => int(r.n) }]} rows={d.rows} />
        </div>) : <Empty />}
      {d && d.rows.length > 0 && <Note title="Reading these coefficients">Values near +1 mean retail and wholesale prices rise and fall together; values near 0 mean little linear relationship; negative values mean they tend to move in opposite directions. Correlation is association, not causation, and two series that both trend upward over several years can show a high correlation for that reason alone.</Note>}
    </Card>
  );
}

function Outliers({ commodity, from, to }: { commodity: string; from: string; to: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [k, setK] = useState<"1.5" | "3">("1.5");
  const one = useApi<any>(apiUrl("/outliers", { commodity, from, to, market, k }));
  const all = useApi<any>(apiUrl("/outliers", { from, to, market, k }));
  const s = one.data?.summary?.[0];
  return (
    <div className="stack">
      <div className="row no-print"><Segmented value={market} onChange={setMarket} options={[{ value: "retail", label: "Retail" }, { value: "wholesale", label: "Wholesale" }]} />
        <Segmented value={k} onChange={setK} options={[{ value: "1.5", label: "Standard (1.5×IQR)" }, { value: "3", label: "Extreme (3×IQR)" }]} /></div>
      <Card title={`IQR outlier detection — ${commodity} (${market})`} sub={one.data?.method}>
        {one.error ? <ErrorBox message={one.error} /> : one.loading && !one.data ? <Spinner /> : !s ? <Empty /> : (
          <>
            <div className="grid g4" style={{ marginBottom: 12 }}>
              <div className="card stat"><div className="label">Outliers</div><div className="value">{int(s.outlierCount)}</div><div className="sub">{pct(s.outlierPercent, 2)} of {int(s.observations)} observations</div></div>
              <div className="card stat"><div className="label">Lower fence</div><div className="value">{inr(s.lowerFence)}</div><div className="sub">{s.low} below</div></div>
              <div className="card stat"><div className="label">Upper fence</div><div className="value">{inr(s.upperFence)}</div><div className="sub">{s.high} above</div></div>
              <div className="card stat"><div className="label">Q1 · Q3 · IQR</div><div className="value" style={{ fontSize: 17 }}>{fmt(s.q1)} · {fmt(s.q3)} · {fmt(s.iqr)}</div></div>
            </div>
            <p className="muted">{one.data.interpretation}</p>
            <Note title="IQR outlier detection">
              Q1 and Q3 are the 25th and 75th percentiles and IQR = Q3 − Q1. The <b>lower fence</b> is Q1 − {k} × IQR = {inr(s.lowerFence)} and the <b>upper fence</b> is Q3 + {k} × IQR = {inr(s.upperFence)}; observations outside the fences are flagged. A flagged value is a statistical outlier, not necessarily an incorrect observation: it may reflect a genuine price spike, a seasonal swing or a step change over the 2019–2024 period. Based on <N n={s.observations} /> valid {market} observations.
            </Note>
            {one.data.outliers.length ? <>
              <Table maxHeight={300} columns={[{ key: "date", label: "Date" }, { key: "price", label: "Price (INR/kg)", render: (r) => fmt(r.price) }, { key: "direction", label: "Direction", render: (r) => <span className={"badge " + (r.direction === "high" ? "b-high" : "b-mod")}>{r.direction}</span> }]} rows={one.data.outliers} />
              {one.data.outlierListTruncated && <p className="small muted">List truncated to the first 500 flagged observations.</p>}</> : <p><span className="badge b-ok">None</span> No observations fall outside the fences.</p>}
          </>)}
      </Card>
      <Card title="Outliers by commodity" sub="Fences are computed separately for each commodity over the selected dates">
        {all.error ? <ErrorBox message={all.error} /> : all.loading && !all.data ? <Spinner /> : all.data ? <Table columns={[{ key: "commodity", label: "Commodity" }, { key: "observations", label: "Obs", render: (r) => int(r.observations) },
          { key: "lowerFence", label: "Lower fence", render: (r) => fmt(r.lowerFence) }, { key: "upperFence", label: "Upper fence", render: (r) => fmt(r.upperFence) }, { key: "outlierCount", label: "Outliers", render: (r) => int(r.outlierCount) }, { key: "outlierPercent", label: "% of obs", render: (r) => fmt(r.outlierPercent, 2) }]} rows={all.data.summary} /> : null}
      </Card>
    </div>
  );
}

function Volatility({ from, to }: { from: string; to: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const { data: d, loading, error } = useApi<any>(apiUrl("/volatility", { from, to, market }));
  return (
    <Card title="Commodity-wise volatility ranking" sub={d?.metric} right={<Segmented value={market} onChange={setMarket} options={[{ value: "retail", label: "Retail" }, { value: "wholesale", label: "Wholesale" }]} />}>
      {error ? <ErrorBox message={error} /> : loading && !d ? <Spinner /> : !d || !d.rows.length ? <Empty /> : (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            {d.thresholds.map((t: any) => <span key={t.level} className="row" style={{ gap: 6 }}><VolBadge level={t.level} /><span className="small">{t.rule}</span><span className="small muted">({d.counts[t.level]} commodities)</span></span>)}
          </div>
          <div className="grid g2" style={{ alignItems: "start" }}>
            <HBars rows={d.rows.map((r: any) => ({ name: `${r.rank}. ${r.commodity}`, value: r.cv, color: LV_COLOR[r.level] }))} format={(v) => fmt(v, 1) + "%"} />
            <Table columns={[{ key: "rank", label: "#" }, { key: "commodity", label: "Commodity" }, { key: "cv", label: "CV %", render: (r) => fmt(r.cv, 1) }, { key: "level", label: "Level", render: (r) => <VolBadge level={r.level} /> }, { key: "mean", label: "Mean ₹/kg", render: (r) => fmt(r.mean) }, { key: "stdDev", label: "SD", render: (r) => fmt(r.stdDev) }, { key: "observations", label: "n", render: (r) => int(r.observations) }]} rows={d.rows} maxHeight={560} />
          </div>
          <p className="muted" style={{ marginBottom: 0 }}>{d.interpretation}</p>
          <Note title="Coefficient of variation (CV)">
            CV = standard deviation ÷ mean × 100. It measures <i>relative</i> variability, so commodities with different price levels can be ranked on one scale. Low: CV below 10%. Moderate: 10% to below 25%. High: 25% or above. Historical CV can also reflect long-term price changes over 2019–2024 (for example inflation), not only short-term swings; the column <i>n</i> shows the valid observations behind each CV.
          </Note>
        </>)}
    </Card>
  );
}


