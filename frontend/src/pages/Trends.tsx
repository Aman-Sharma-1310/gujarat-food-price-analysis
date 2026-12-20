import { useState } from "react";
import { apiUrl, useApi, useCommodities, fmt, inr, int, pct, monthLabel } from "../api";
import { Card, DateFilters, Empty, ErrorBox, Legend, PageHead, Spinner, Table, Tabs, COLORS } from "../ui";
import { LineChart, BarChart } from "../charts";
import { SeasonalByYearSection, GapTrendSection } from "./ExtraCharts";

type View = "daily" | "monthly" | "quarterly" | "yearly" | "seasonal" | "rvw";

export default function Trends() {
  const { names } = useCommodities();
  const [commodity, setCommodity] = useState("all");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [view, setView] = useState<View>("monthly");
  const gran = view === "rvw" ? "monthly" : view;
  const bad = !!(from && to && from > to);
  const { data: d, loading, error } = useApi<any>(bad ? null : apiUrl("/trends", { commodity, from, to, granularity: gran }));
  const pts: any[] = d?.points ?? [];
  const lbl = (p: any) => (gran === "monthly" ? monthLabel(p.period) : p.label);
  const legend = <Legend items={[{ name: "Retail (INR/kg)", color: COLORS.retail }, { name: "Wholesale (INR/kg, ÷100)", color: COLORS.wholesale }]} />;
  const two = (key: "retail" | "wholesale" | "gap" | "retailIndex" | "wholesaleIndex") => pts.map((p) => p[key]);

  const body = () => {
    if (bad) return <ErrorBox message="The start date is after the end date." />;
    if (error) return <ErrorBox message={error} />;
    if (!d || d.granularity !== gran) return <Spinner />;
    if (!pts.length) return <Empty />;
    const subject = commodity === "all" ? "All commodities (unweighted average)" : commodity;
    if (view === "daily" || view === "monthly") return (
      <Card title={`${view === "daily" ? "Daily" : "Monthly average"} price trend — ${subject}`} sub={`${int(pts.length)} ${view === "daily" ? "days" : "months"} with data. Gaps mean no valid observation.`} right={legend}>
        <LineChart decimals={2} labels={pts.map(lbl)} series={[{ name: "Retail", color: COLORS.retail, values: two("retail") }, { name: "Wholesale", color: COLORS.wholesale, values: two("wholesale") }]} />
      </Card>
    );
    if (view === "quarterly") return (
      <div className="stack">
        <Card title={`Quarterly comparison — ${subject}`} sub="Average price per quarter, INR/kg" right={legend}>
          <BarChart decimals={2} labels={pts.map(lbl)} series={[{ name: "Retail", color: COLORS.retail, values: two("retail") }, { name: "Wholesale", color: COLORS.wholesale, values: two("wholesale") }]} />
        </Card>
        <Card title="Quarter × year (retail, INR/kg)" sub="Compare the same quarter across years">
          <QuarterGrid pts={pts} />
        </Card>
      </div>
    );
    if (view === "yearly") return (
      <div className="stack">
        <Card title={`Year-wise comparison — ${subject}`} sub="Average price per calendar year, INR/kg (2024 covers Jan–Aug only)" right={legend}>
          <BarChart decimals={2} labels={pts.map(lbl)} series={[{ name: "Retail", color: COLORS.retail, values: two("retail") }, { name: "Wholesale", color: COLORS.wholesale, values: two("wholesale") }]} />
        </Card>
        <Card title="Year-wise table">
          <Table columns={[{ key: "label", label: "Year" }, { key: "retail", label: "Retail ₹/kg", render: (p) => fmt(p.retail) }, { key: "ry", label: "Retail YoY", render: (p) => yoy(pts, p, "retail") },
            { key: "wholesale", label: "Wholesale ₹/kg", render: (p) => fmt(p.wholesale) }, { key: "wq", label: "Wholesale ₹/quintal", render: (p) => (p.wholesale === null ? "—" : fmt(p.wholesale * 100, 0)) },
            { key: "wy", label: "Wholesale YoY", render: (p) => yoy(pts, p, "wholesale") }, { key: "retailCount", label: "Retail obs", render: (p) => int(p.retailCount) }, { key: "wholesaleCount", label: "Wholesale obs", render: (p) => int(p.wholesaleCount) }]} rows={pts} />
        </Card>
      </div>
    );
    if (view === "seasonal") return (
      <div className="stack">
        <Card title={`Seasonal analysis — ${subject}`} sub={d.indexNote + " 100 = overall average."} right={legend}>
          <LineChart unit="" decimals={1} labels={pts.map(lbl)} baseline={100} series={[{ name: "Retail index", color: COLORS.retail, values: two("retailIndex") }, { name: "Wholesale index", color: COLORS.wholesale, values: two("wholesaleIndex") }]} />
          {d.summary && <p className="muted" style={{ marginBottom: 0 }}>{d.summary}</p>}
        </Card>
        <Card title="Season summary" sub="Winter Dec–Feb · Summer Mar–May · Monsoon Jun–Sep · Post-monsoon Oct–Nov">
          <Table columns={[{ key: "season", label: "Season" }, { key: "retail", label: "Retail ₹/kg", render: (s) => fmt(s.retail) }, { key: "ri", label: "Retail index", render: (s) => fmt(s.retailIndex, 1) },
            { key: "rn", label: "Retail n", render: (s) => int(s.retailCount) }, { key: "wholesale", label: "Wholesale ₹/kg", render: (s) => fmt(s.wholesale) }, { key: "wi", label: "Wholesale index", render: (s) => fmt(s.wholesaleIndex, 1) }, { key: "wn", label: "Wholesale n", render: (s) => int(s.wholesaleCount) }]} rows={d.seasons} />
        </Card>
        <SeasonalByYearSection commodity={commodity} from={from} to={to} />
      </div>
    );
    // Retail vs Wholesale: retain the two detailed gap-trend charts only.
    return <GapTrendSection commodity={commodity} from={from} to={to} />;
  };

  return (
    <div className="stack">
      <PageHead title="Price Trends" subtitle="Daily, monthly, quarterly, yearly and seasonal price movements. Gujarat, India — State-level coverage." />
      <DateFilters commodity={commodity} onCommodity={setCommodity} names={names} allOption from={from} to={to} onFrom={setFrom} onTo={setTo} />
      <Tabs value={view} onChange={setView} options={[{ value: "daily", label: "Daily" }, { value: "monthly", label: "Monthly" }, { value: "quarterly", label: "Quarterly" }, { value: "yearly", label: "Year-wise" }, { value: "seasonal", label: "Seasonal" }, { value: "rvw", label: "Retail vs Wholesale" }]} />
      {commodity === "all" && <div className="small muted">“All commodities” is a simple average of every observation (not a price index); choose a commodity for like-for-like trends.</div>}
      {body()}
    </div>
  );
}

function yoy(pts: any[], p: any, key: "retail" | "wholesale") {
  const i = pts.indexOf(p), prev = pts[i - 1];
  if (!prev || prev[key] === null || p[key] === null) return "—";
  const v = ((p[key] - prev[key]) / prev[key]) * 100;
  return <span style={{ color: v >= 0 ? "#b45309" : "#15803d" }}>{v >= 0 ? "+" : ""}{pct(v)}</span>;
}

function QuarterGrid({ pts }: { pts: any[] }) {
  const years = [...new Set(pts.map((p) => p.period.slice(0, 4)))];
  const rows = years.map((y) => ({ y, ...Object.fromEntries([1, 2, 3, 4].map((q) => [`Q${q}`, pts.find((p) => p.period === `${y}-Q${q}`)])) }));
  return <Table columns={[{ key: "y", label: "Year" }, ...[1, 2, 3, 4].map((q) => ({ key: `Q${q}`, label: `Q${q}`, render: (r: any) => fmt(r[`Q${q}`]?.retail) }))]} rows={rows} />;
}
