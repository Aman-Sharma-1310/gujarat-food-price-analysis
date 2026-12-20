import { useEffect, useState } from "react";
import { apiUrl, useApi, useCommodities, fmt, inr, int, pct, dateNice } from "../api";
import { Card, DateFilters, Empty, ErrorBox, N, PageHead, Spinner, Stat, Table, VolBadge } from "../ui";

export default function Commodity() {
  const { names, error: cErr, loading: cLoad } = useCommodities();
  const [commodity, setCommodity] = useState("");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  useEffect(() => { if (!commodity && names.length) setCommodity(names[0]); }, [names]);
  const bad = !!(from && to && from > to);
  const a = useApi<any>(commodity && !bad ? apiUrl(`/commodities/${encodeURIComponent(commodity)}/analysis`, { from, to }) : null);
  if (cLoad) return <Spinner />;
  if (cErr) return <ErrorBox message={cErr} />;
  const d = a.data;
  const rows = d ? [
    ["Observations (valid prices)", int(d.retail.count), int(d.wholesale.count), int(d.wholesaleOriginal.count)],
    ["Mean", d.retail.mean, d.wholesale.mean, d.wholesaleOriginal.mean],
    ["Median", d.retail.median, d.wholesale.median, d.wholesaleOriginal.median],
    ["Minimum", d.retail.min, d.wholesale.min, d.wholesaleOriginal.min],
    ["Maximum", d.retail.max, d.wholesale.max, d.wholesaleOriginal.max],
    ["Standard deviation", d.retail.stdDev, d.wholesale.stdDev, d.wholesaleOriginal.stdDev],
    ["Variance", d.retail.variance, d.wholesale.variance, d.wholesaleOriginal.variance],
    ["Coefficient of variation (%)", d.retail.cv, d.wholesale.cv, d.wholesaleOriginal.cv],
  ] : [];
  const cell = (v: any, i: number) => (typeof v === "string" ? v : fmt(v, i === 7 ? 1 : 2));
  return (
    <div className="stack">
      <PageHead title="Commodity Analysis" subtitle="Retail and wholesale price statistics for one commodity. Gujarat, India — State-level coverage." />
      <DateFilters commodity={commodity} onCommodity={setCommodity} names={names} from={from} to={to} onFrom={setFrom} onTo={setTo} />
      {bad && <ErrorBox message="The start date is after the end date. Adjust the range to continue." />}
      {a.error && <ErrorBox message={a.error} />}
      {a.loading && !d && <Spinner />}
      {d && d.retail.count === 0 && d.wholesale.count === 0 && <Empty />}
      {d && (d.retail.count > 0 || d.wholesale.count > 0) && (
        <>
          <div className="grid g4">
            <Stat label="Average retail price" value={<>{inr(d.retail.mean)}<span className="muted" style={{ fontSize: 13 }}> /kg</span></>} sub={<>Median {inr(d.retail.median)} <N n={d.retail.count} /></>} />
            <Stat label="Average wholesale price" value={<>{inr(d.wholesale.mean)}<span className="muted" style={{ fontSize: 13 }}> /kg</span></>} sub={<>Original: {inr(d.wholesaleOriginal.mean, 0)} /quintal <N n={d.wholesale.count} /></>} />
            <Stat label="Retail – wholesale difference" value={<>{inr(d.difference.meanRetailMinusMeanWholesaleInrPerKg)}<span className="muted" style={{ fontSize: 13 }}> /kg</span></>}
              sub={<>{pct(d.difference.meanDifferencePercentOfWholesale)} of wholesale (difference of means) <N n={d.retail.count} label="retail" /> <N n={d.wholesale.count} label="wholesale" /></>} />
            <Stat label="Price volatility (retail CV)" value={<>{pct(d.volatility.cv)} <VolBadge level={d.volatility.level} /></>} sub={<>Range {inr(d.retail.min)} – {inr(d.retail.max)} <N n={d.retail.count} /></>} />
          </div>
          <Card title="Detailed statistics" sub="Retail in INR/kg · wholesale shown in both INR/kg (converted ÷100) and original INR/quintal. Missing prices are excluded, never zero.">
            <Table columns={[{ key: "0", label: "Statistic", render: (r) => r[0] }, { key: "1", label: "Retail (INR/kg)", render: (r) => cell(r[1], rows.indexOf(r)) },
              { key: "2", label: "Wholesale (INR/kg)", render: (r) => cell(r[2], rows.indexOf(r)) }, { key: "3", label: "Wholesale original (INR/quintal)", render: (r) => cell(r[3], rows.indexOf(r)) }]} rows={rows} />
            <div className="grid g3" style={{ marginTop: 14 }}>
              <div className="small muted"><b>Paired comparison</b><br />On {int(d.difference.paired.pairedCount)} matched dates retail averaged {inr(d.difference.paired.meanGapInrPerKg)}/kg ({pct(d.difference.paired.meanGapPercentOfWholesale)}) above wholesale; retail was higher on {pct((d.difference.paired.retailHigherShare ?? 0) * 100, 0)} of them.</div>
              <div className="small muted"><b>Correlation</b> (Pearson r = {fmt(d.difference.paired.correlation.r, 3)}, <N n={d.difference.paired.correlation.n} label="matched" />)<br />{d.difference.paired.correlation.interpretation}</div>
              <div className="small muted"><b>Coverage</b><br />Retail {dateNice(d.coverage.retail.from)} – {dateNice(d.coverage.retail.to)} ({int(d.coverage.retail.rows)} rows, {d.coverage.retail.missing} missing prices, {d.coverage.retail.flaggedDuplicates} flagged duplicates). Wholesale {dateNice(d.coverage.wholesale.from)} – {dateNice(d.coverage.wholesale.to)} ({int(d.coverage.wholesale.rows)} rows, {d.coverage.wholesale.missing} missing).</div>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
