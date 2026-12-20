import { useState } from "react";
import { apiUrl, useApi, inr, int, dateNice, monthLabel, monthYearFull } from "../api";
import { Banner, Card, ErrorBox, HBars, N, PageHead, Spinner, Stat, Table, Legend, COLORS } from "../ui";
import { LineChart, BarChart } from "../charts";

export default function Overview() {
  const [k, setK] = useState(0);
  const { data: d, loading, error } = useApi<any>(apiUrl("/overview"), k);
  if (loading && !d) return <Spinner />;
  if (error) return <ErrorBox message={error} onRetry={() => setK(k + 1)} />;
  if (!d) return null;
  const t = d.totals, q = d.dataQuality;
  const years = [...new Set([...q.yearlyRecords.retail, ...q.yearlyRecords.wholesale].map((r: any) => r.y))].sort() as string[];
  return (
    <div className="stack">
      <PageHead title="Overview" subtitle={`Historical retail and wholesale food-price analysis across ${d.totals.commodities} commodities in Gujarat, India (${monthYearFull(d.dateRange.from)} – ${monthYearFull(d.dateRange.to)}).`} />
      <Banner><b>{d.coverage}</b><span>·</span><span>State-level data only; no district-level observations. Historical records {dateNice(d.dateRange.from)} – {dateNice(d.dateRange.to)} (latest observation: {monthYearFull(d.dateRange.to)}); not live prices.</span></Banner>

      <div className="grid g4">
        <Stat label="Retail observations" value={int(t.retailObservations)} sub={`${int(q.retail.validPrices)} with a valid price`} />
        <Stat label="Wholesale observations" value={int(t.wholesaleObservations)} sub={`${int(q.wholesale.validPrices)} with a valid price`} />
        <Stat label="Total observations" value={int(t.totalObservations)} sub="Retail + wholesale (matched table not counted)" />
        <Stat label="Commodities" value={t.commodities} sub="Gujarat state-level series" />
      </div>
      <div className="grid g3">
        <Stat label="Available date range" value={<span style={{ fontSize: 18 }}>{dateNice(d.dateRange.from)} → {dateNice(d.dateRange.to)}</span>}
          sub={`Retail to ${dateNice(d.dateRange.retail.to)} · Wholesale to ${dateNice(d.dateRange.wholesale.to)}`} />
        <Stat label="Average retail price" value={<>{inr(d.averages.retailInrPerKg)}<span style={{ fontSize: 13 }} className="muted"> /kg</span></>} sub={<>Mean of all valid retail observations <N n={q.retail.validPrices} /></>} />
        <Stat label="Average wholesale price" value={<>{inr(d.averages.wholesaleInrPerKg)}<span style={{ fontSize: 13 }} className="muted"> /kg</span></>} sub={<>Original unit: {inr(d.averages.wholesaleInrPerQuintal, 0)} /quintal (÷100 = INR/kg) <N n={q.wholesale.validPrices} /></>} />
      </div>

      <Card title="Historical price trend" sub="Monthly average across all commodities, INR/kg (wholesale converted from INR/quintal). Unweighted benchmark, not a price index."
        right={<Legend items={[{ name: "Retail (INR/kg)", color: COLORS.retail }, { name: "Wholesale (INR/kg)", color: COLORS.wholesale }]} />}>
        <LineChart labels={d.trend.map((p: any) => monthLabel(p.period))} series={[
          { name: "Retail", color: COLORS.retail, values: d.trend.map((p: any) => p.retail) },
          { name: "Wholesale", color: COLORS.wholesale, values: d.trend.map((p: any) => p.wholesale) }]} />
      </Card>

      <div className="grid g2">
        <Card title="Highest average-priced commodities" sub="Mean retail price, INR/kg">
          <HBars rows={d.highestAverage.map((c: any) => ({ name: c.name, value: c.retailAvgInrPerKg }))} format={(v) => inr(v)} />
        </Card>
        <Card title="Lowest average-priced commodities" sub="Mean retail price, INR/kg">
          <HBars rows={d.lowestAverage.map((c: any) => ({ name: c.name, value: c.retailAvgInrPerKg }))} format={(v) => inr(v)} color="#65a30d" max={d.highestAverage[0].retailAvgInrPerKg} />
        </Card>
      </div>

      <Card title="Data quality summary" sub="Checked against the bundled audit file. Every figure is queried from SQLite.">
        <div className="stack">
          <div>
            <Table columns={[
              { key: "check", label: "Validation check" },
              { key: "expected", label: "Expected", render: (r) => int(r.expected) },
              { key: "actual", label: "In database", render: (r) => int(r.actual) },
              { key: "ok", label: "Status", render: (r) => <span className={"badge " + (r.ok ? "b-ok" : "b-bad")}>{r.ok ? "Match" : "Mismatch"}</span> },
            ]} rows={q.validation} />
          </div>
          <div>
            <h3 style={{ marginBottom: 6 }}>Records per year</h3>
            <Legend items={[{ name: "Retail", color: COLORS.retail }, { name: "Wholesale", color: COLORS.wholesale }]} />
            <BarChart unit="" decimals={0} height={220} labels={years} series={[
              { name: "Retail", color: COLORS.retail, values: years.map((y) => q.yearlyRecords.retail.find((r: any) => r.y === y)?.n ?? null) },
              { name: "Wholesale", color: COLORS.wholesale, values: years.map((y) => q.yearlyRecords.wholesale.find((r: any) => r.y === y)?.n ?? null) }]} />
          </div>
        </div>
        <div className="grid g3" style={{ marginTop: 14 }}>
          <div className="card"><h3>Missing prices</h3><p className="muted small" style={{ margin: "4px 0 0" }}>Retail <b>{int(q.retail.missingPrices)}</b> · Wholesale <b>{int(q.wholesale.missingPrices)}</b><br />Kept as missing, never replaced by zero.</p></div>
          <div className="card"><h3>Flagged duplicates</h3><p className="muted small" style={{ margin: "4px 0 0" }}>Retail <b>{int(q.retail.flaggedDuplicateRows)}</b> rows · Wholesale <b>{int(q.wholesale.flaggedDuplicateRows)}</b><br />Retained and flagged, not discarded.</p></div>
          <div className="card"><h3>Matched comparison</h3><p className="muted small" style={{ margin: "4px 0 0" }}><b>{int(q.matched.rows)}</b> rows, <b>{int(q.matched.completePairs)}</b> complete pairs<br />Derived table; not extra observations.</p></div>
        </div>
        <ul className="interp small muted" style={{ marginTop: 12 }}>{q.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}</ul>
      </Card>
    </div>
  );
}
