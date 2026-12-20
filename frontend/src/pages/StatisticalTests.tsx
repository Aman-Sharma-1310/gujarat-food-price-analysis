import { useEffect, useState } from "react";
import { apiUrl, useApi, useCommodities, fmt, inr, int } from "../api";
import { Card, DateFilters, ErrorBox, Note, PageHead, Segmented, Spinner, Table, Tabs } from "../ui";

type Section = "hypothesis" | "anova" | "chi" | "wilcoxon" | "kruskal" | "mann_kendall" | "friedman" | "levene";

const num = (v: number | null | undefined, d = 4) => v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
const pLabel = (p: number | null | undefined) => p === null || p === undefined ? "—" : p < 0.0001 ? "< 0.0001" : num(p, 4);
const badge = (sig: boolean | null | undefined) => sig === null || sig === undefined ? <span className="badge b-mod">Not evaluated</span> : sig ? <span className="badge b-ok">Statistically significant</span> : <span className="badge b-mod">Not significant</span>;
const Kpi = ({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) => <div className="card stat"><div className="label">{label}</div><div className="value">{value}</div>{sub && <div className="sub">{sub}</div>}</div>;
const MarketPick = ({ market, onChange }: { market: "retail" | "wholesale"; onChange: (m: "retail" | "wholesale") => void }) =>
  <div className="row no-print" style={{ marginBottom: 12 }}><span className="small muted">Market:</span><Segmented value={market} onChange={onChange} options={[{ value: "retail", label: "Retail" }, { value: "wholesale", label: "Wholesale" }]} /></div>;
const Steps = ({ items }: { items: [string, React.ReactNode][] }) => <Table columns={[{ key: "k", label: "Step" }, { key: "v", label: "Result" }]} rows={items.map(([k, v]) => ({ k, v }))} />;

export default function StatisticalTests() {
  const { names } = useCommodities();
  const [commodity, setCommodity] = useState("");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [section, setSection] = useState<Section>("hypothesis");
  useEffect(() => { if (!commodity && names.length) setCommodity(names[0]); }, [names]);
  const bad = !!(from && to && from > to);
  return (
    <div className="stack">
      <PageHead title="Statistical Tests" subtitle="Inferential statistics on the stored price records: hypothesis tests (t-tests), one-way ANOVA, chi-square test, Wilcoxon signed-rank test (Pre- vs Post-COVID), Kruskal–Wallis H test (year-wise comparison), Mann–Kendall trend test & Sen's slope, Friedman test (matched blocks), and Levene's test (Brown–Forsythe variance test), each in its own dedicated section. Significance level α = 0.05." />
      <DateFilters commodity={commodity} onCommodity={setCommodity} names={names} from={from} to={to} onFrom={setFrom} onTo={setTo} />
      <Tabs value={section} onChange={setSection} options={[
        { value: "hypothesis", label: "1. Hypothesis Test (t-tests)" },
        { value: "anova", label: "2. One-Way ANOVA" },
        { value: "chi", label: "3. Chi-Square Test" },
        { value: "wilcoxon", label: "4. Wilcoxon Signed-Rank Test" },
        { value: "kruskal", label: "5. Kruskal–Wallis H Test" },
        { value: "mann_kendall", label: "6. Mann–Kendall Trend Test" },
        { value: "friedman", label: "7. Friedman Test" },
        { value: "levene", label: "8. Levene's Test (Volatility)" },
      ]} />
      {bad ? <ErrorBox message="The start date is after the end date." /> : !commodity ? <Spinner /> : (
        <>
          {section === "hypothesis" && <HypothesisSection commodity={commodity} from={from} to={to} />}
          {section === "anova" && <AnovaSection commodity={commodity} from={from} to={to} />}
          {section === "chi" && <ChiSquareSection commodity={commodity} from={from} to={to} />}
          {section === "wilcoxon" && <WilcoxonSection commodity={commodity} />}
          {section === "kruskal" && <KruskalSection commodity={commodity} />}
          {section === "mann_kendall" && <MannKendallSection commodity={commodity} from={from} to={to} />}
          {section === "friedman" && <FriedmanSection commodity={commodity} />}
          {section === "levene" && <LeveneSection commodity={commodity} />}
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- 1. Hypothesis tests */
function HypothesisSection({ commodity, from, to }: { commodity: string; from: string; to: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [yearA, setYearA] = useState(""); const [yearB, setYearB] = useState("");
  const paired = useApi<any>(apiUrl("/statistical-tests/paired-t", { commodity, from, to }));
  const two = useApi<any>(apiUrl("/statistical-tests/two-sample-t", { commodity, market, yearA, yearB }));
  const years: number[] = two.data?.availableYears ?? [];
  const p = paired.data, t = two.data;
  return (
    <div className="stack">
      <Card title="What is a hypothesis test?" sub="A formal procedure to judge a claim about a population using sample data">
        <ol className="interp">
          <li>State the null hypothesis H₀ (no difference / no effect) and the alternative H₁.</li>
          <li>Choose the significance level α (here 0.05) and compute the test statistic.</li>
          <li>Find the p-value: the probability of a result at least this extreme if H₀ were true.</li>
          <li>If p &lt; α, reject H₀; otherwise fail to reject H₀. A small p-value shows evidence, not the size or practical importance of an effect.</li>
        </ol>
      </Card>

      <Card title="Test A — Paired t-test: retail vs wholesale price" sub={`Is the mean retail − wholesale price gap for ${commodity} different from zero? Uses same-date matched pairs and the selected date range.`}>
        {paired.error ? <ErrorBox message={paired.error} /> : paired.loading && !p ? <Spinner /> : p ? <div className="stack">
          <div className="grid g4">
            <Kpi label="Matched pairs (n)" value={int(p.n)} sub={`df = ${int(p.df)}`} />
            <Kpi label="Mean difference" value={inr(p.meanDifference)} sub="Retail − wholesale per kg" />
            <Kpi label="t statistic" value={num(p.tStatistic)} sub="Two-sided test" />
            <Kpi label="p-value" value={pLabel(p.pValue)} sub={badge(p.significant)} />
          </div>
          <Steps items={[
            ["H₀", p.nullHypothesis], ["H₁", p.alternativeHypothesis],
            ["Std. deviation of differences", inr(p.standardDeviation)], ["Standard error", inr(p.standardError)],
            ["95% CI for mean difference", p.confidenceInterval95 ? `${inr(p.confidenceInterval95[0])} to ${inr(p.confidenceInterval95[1])}` : "—"],
            ["Significance level (α)", "0.05"], ["Decision", p.decision]]} />
          <Note title="Interpretation">{p.interpretation}</Note>
          <Note title="Assumptions and caution">{p.assumptionNote}</Note>
        </div> : null}
      </Card>

      <Card title="Test B — Two-sample (Welch) t-test: price in one year vs another" sub={`Did the mean ${market} price of ${commodity} change between two calendar years? (Uses the chosen years; the date filter above does not apply.)`}
        right={<div className="row no-print"><MarketPick market={market} onChange={(m) => { setMarket(m); setYearA(""); setYearB(""); }} /></div>}>
        <div className="row no-print" style={{ marginBottom: 12 }}>
          <span className="small muted">Compare year</span>
          <select value={yearA || String(t?.yearA ?? "")} onChange={(e: { target: { value: string } }) => setYearA(e.target.value)}>{years.map(y => <option key={y} value={y}>{y}</option>)}</select>
          <span className="small muted">with year</span>
          <select value={yearB || String(t?.yearB ?? "")} onChange={(e: { target: { value: string } }) => setYearB(e.target.value)}>{years.map(y => <option key={y} value={y}>{y}</option>)}</select>
        </div>
        {two.error ? <ErrorBox message={two.error} /> : two.loading && !t ? <Spinner /> : t ? <div className="stack">
          <div className="grid g4">
            <Kpi label="Mean difference" value={inr(t.meanDifference)} sub={`${t.yearB} − ${t.yearA}, per kg`} />
            <Kpi label="t statistic" value={num(t.tStatistic)} sub={`Welch df = ${num(t.df, 1)}`} />
            <Kpi label="p-value" value={pLabel(t.pValue)} sub={badge(t.significant)} />
            <Kpi label="Cohen's d" value={num(t.cohensD, 3)} sub="Effect size" />
          </div>
          <Table columns={[{ key: "year", label: "Year" }, { key: "observations", label: "Observations", render: r => int(r.observations) }, { key: "mean", label: "Mean (₹/kg)", render: r => inr(r.mean) }, { key: "standardDeviation", label: "SD (₹/kg)", render: r => inr(r.standardDeviation) }]} rows={t.groups} />
          <Steps items={[["H₀", t.nullHypothesis], ["H₁", t.alternativeHypothesis], ["Standard error", inr(t.standardError)],
            ["95% CI for difference", t.confidenceInterval95 ? `${inr(t.confidenceInterval95[0])} to ${inr(t.confidenceInterval95[1])}` : "—"], ["Decision", t.decision]]} />
          <Note title="Interpretation">{t.interpretation}</Note>
          <Note title="Assumptions and caution">{t.assumptionNote}</Note>
        </div> : null}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- 2. One-way ANOVA */
function AnovaSection({ commodity, from, to }: { commodity: string; from: string; to: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const { data: a, loading, error } = useApi<any>(apiUrl("/statistical-tests/anova", { commodity, from, to, market }));
  return (
    <div className="stack">
      <Card title="One-way ANOVA — Seasonal price comparison" sub={`Does the mean ${market} price of ${commodity} differ across Winter (Dec–Feb), Summer (Mar–May), Monsoon (Jun–Sep) and Post-monsoon (Oct–Nov)?`}
        right={<MarketPick market={market} onChange={setMarket} />}>
        {error ? <ErrorBox message={error} /> : loading && !a ? <Spinner /> : a ? <div className="stack">
          <div className="grid g4">
            <Kpi label="Observations (N)" value={int(a.n)} sub={`Across ${a.k} seasons`} />
            <Kpi label="F statistic" value={num(a.fStatistic)} sub={`df = ${a.dfBetween}, ${int(a.dfWithin)}`} />
            <Kpi label="p-value" value={pLabel(a.pValue)} sub={badge(a.significant)} />
            <Kpi label="Effect size (η²)" value={num(a.etaSquared)} sub="Share of variation explained by season" />
          </div>
          <Table columns={[{ key: "season", label: "Season" }, { key: "observations", label: "Observations", render: r => int(r.observations) }, { key: "mean", label: "Mean (₹/kg)", render: r => inr(r.mean) }, { key: "median", label: "Median (₹/kg)", render: r => inr(r.median) }, { key: "standardDeviation", label: "SD (₹/kg)", render: r => inr(r.standardDeviation) }]} rows={a.groups} />
          <Table columns={[{ key: "m", label: "ANOVA table" }, { key: "ss", label: "Sum of squares" }, { key: "df", label: "df" }, { key: "ms", label: "Mean square" }, { key: "f", label: "F" }, { key: "p", label: "p-value" }]} rows={[
            { m: "Between seasons", ss: num(a.ssBetween), df: a.dfBetween, ms: num(a.msBetween), f: num(a.fStatistic), p: pLabel(a.pValue) },
            { m: "Within seasons (error)", ss: num(a.ssWithin), df: int(a.dfWithin), ms: num(a.msWithin), f: "", p: "" },
            { m: "Total", ss: num(a.ssBetween + a.ssWithin), df: int(a.dfBetween + a.dfWithin), ms: "", f: "", p: "" }]} />
          <Steps items={[["H₀", a.nullHypothesis], ["H₁", a.alternativeHypothesis], ["Significance level (α)", "0.05"], ["Decision", a.decision]]} />
          <Note title="Interpretation">{a.interpretation}</Note>
          <Note title="Assumptions and caution">{a.assumptionNote}</Note>
        </div> : null}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- 3. Chi-square */
function ChiSquareSection({ commodity, from, to }: { commodity: string; from: string; to: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [by, setBy] = useState<"season" | "year">("season");
  const { data: c, loading, error } = useApi<any>(apiUrl("/statistical-tests/chi-square", { commodity, from, to, market, by }));
  const what = by === "season" ? "season" : "year";
  return (
    <div className="stack">
      <Card title={`Chi-square test of independence — Price level vs ${what}`} sub={`Is the price level (Low / Medium / High) of ${commodity} associated with the ${what}? Each daily price is classed into a price band by the tercile cut-offs of the selected range.`}
        right={<div className="row no-print"><Segmented value={by} onChange={setBy} options={[{ value: "season", label: "By season" }, { value: "year", label: "By year" }]} /></div>}>
        <MarketPick market={market} onChange={setMarket} />
        {error ? <ErrorBox message={error} /> : loading && !c ? <Spinner /> : c ? <div className="stack">
          <div className="grid g4">
            <Kpi label="Observations (N)" value={int(c.n)} sub={`${c.rows} × ${c.columns} table`} />
            <Kpi label="χ² statistic" value={num(c.chiSquare, 2)} sub={`df = ${c.df}`} />
            <Kpi label="p-value" value={pLabel(c.pValue)} sub={badge(c.significant)} />
            <Kpi label="Cramér's V" value={num(c.cramersV, 3)} sub={`${c.effectStrength} association`} />
          </div>
          <Table columns={[{ key: "category", label: by === "season" ? "Season" : "Year" },
            ...c.bandLabels.map((b: string, j: number) => ({ key: "b" + j, label: `${b} — observed (expected)`, render: (r: any) => `${int(r.observed[j])} (${fmt(r.expected[j], 1)})` })),
            { key: "total", label: "Total", render: (r: any) => int(r.total) }]} rows={c.table} />
          <Table columns={[{ key: "category", label: "Standardized residuals" }, ...c.bandLabels.map((b: string, j: number) => ({ key: "r" + j, label: b, render: (r: any) => <span style={Math.abs(r.residuals[j]) > 2 ? { fontWeight: 700 } : undefined}>{fmt(r.residuals[j], 2)}</span> }))]} rows={c.table} />
          <p className="small muted" style={{ margin: 0 }}>Price bands: Low ≤ {inr(c.bandCutoffs.lowUpTo)}/kg, Medium ≤ {inr(c.bandCutoffs.mediumUpTo)}/kg, High above. Bold residuals lie beyond ±2.</p>
          <Steps items={[["H₀", c.nullHypothesis], ["H₁", c.alternativeHypothesis], ["Smallest expected count", `${fmt(c.minExpected, 1)} (${c.assumptionMet ? "all cells ≥ 5, assumption met" : `${c.cellsBelowFive} cell(s) below 5, interpret with caution`})`], ["Significance level (α)", "0.05"], ["Decision", c.decision]]} />
          <Note title="Interpretation">{c.interpretation}</Note>
          <Note title="Assumptions and caution">{c.assumptionNote}</Note>
        </div> : null}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- 4. Wilcoxon Signed-Rank Test */
function WilcoxonSection({ commodity }: { commodity: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [matching, setMatching] = useState<"calendar_month" | "sequential">("calendar_month");
  const { data: w, loading, error } = useApi<any>(apiUrl("/statistical-tests/wilcoxon", { commodity, market, matching }));

  return (
    <div className="stack">
      <Card title="4. Wilcoxon Signed-Rank Test — Pre-COVID vs Post-COVID Price Comparison"
        sub={`Non-parametric paired comparison: Did food prices for ${commodity} change significantly after the onset of COVID-19? Paired by matched monthly observations to eliminate high-frequency serial correlation and control for seasonality.`}
        right={
          <div className="row no-print" style={{ gap: 12 }}>
            <MarketPick market={market} onChange={setMarket} />
            <Segmented value={matching} onChange={setMatching} options={[
              { value: "calendar_month", label: "Calendar months (n=12, seasonal match)" },
              { value: "sequential", label: "Sequential months (n=14, horizon match)" },
            ]} />
          </div>
        }>
        <div className="banner" style={{ marginBottom: 12 }}>
          <div>
            <b>Pre-COVID Period:</b> January 2019 – February 2020 (14 months) &nbsp;•&nbsp; 
            <b>Post-COVID Period:</b> March 2020 – December 2021 (22 months) &nbsp;•&nbsp;
            <span className="muted">Matching: {matching === "calendar_month" ? "Corresponding calendar months (Jan–Dec) paired to eliminate seasonal confounding" : "Sequential 14-month paired horizon"}</span>
          </div>
        </div>

        {error ? <ErrorBox message={error} /> : loading && !w ? <Spinner /> : w ? <div className="stack">
          <div className="grid g4">
            <Kpi label="Matched pairs (N)" value={int(w.nPairs)} sub={`Effective non-zero = ${int(w.nEffective)}`} />
            <Kpi label="Median price change" value={`${w.medianDifference >= 0 ? "+" : "−"}${inr(Math.abs(w.medianDifference))}/kg`} sub={`Hodges-Lehmann: ${w.hodgesLehmannEstimate >= 0 ? "+" : "−"}${inr(Math.abs(w.hodgesLehmannEstimate))}/kg`} />
            <Kpi label="Wilcoxon statistic (W)" value={num(w.wStatistic, 1)} sub={`W⁺ = ${num(w.wPlus, 1)}, W⁻ = ${num(w.wMinus, 1)}`} />
            <Kpi label="p-value (two-sided)" value={pLabel(w.pValue)} sub={badge(w.significant)} />
          </div>

          <Table columns={[
            { key: "label", label: matching === "calendar_month" ? "Calendar Month" : "Paired Horizon" },
            { key: "prePrice", label: "Pre-COVID (₹/kg)", render: (r: any) => inr(r.prePrice) },
            { key: "postPrice", label: "Post-COVID (₹/kg)", render: (r: any) => inr(r.postPrice) },
            { key: "diff", label: "Difference (Post − Pre)", render: (r: any) => (
              <span style={{ fontWeight: 600, color: r.diff > 0 ? "var(--red)" : r.diff < 0 ? "var(--green-700)" : "inherit" }}>
                {r.diff >= 0 ? "+" : "−"}{inr(Math.abs(r.diff))}
              </span>
            )},
            { key: "absDiff", label: "|Difference|", render: (r: any) => inr(r.absDiff) },
            { key: "rank", label: "Rank (|D|)", render: (r: any) => r.rank !== null ? num(r.rank, 1) : "— (tied at 0)" },
            { key: "signedRank", label: "Signed Rank", render: (r: any) => r.signedRank !== null ? (
              <span style={{ fontWeight: 600, color: r.signedRank > 0 ? "var(--red)" : "var(--green-700)" }}>
                {r.signedRank > 0 ? `+${num(r.signedRank, 1)}` : num(r.signedRank, 1)}
              </span>
            ) : "—" },
          ]} rows={w.pairs} />

          <Steps items={[
            ["H₀ (Null hypothesis)", w.nullHypothesis],
            ["H₁ (Alternative hypothesis)", w.alternativeHypothesis],
            ["Distribution of differences", `${int(w.nPositive)} month(s) increased post-COVID, ${int(w.nNegative)} decreased, ${int(w.nZero)} unchanged`],
            ["Sum of positive ranks (W⁺)", num(w.wPlus, 1)],
            ["Sum of negative ranks (W⁻)", num(w.wMinus, 1)],
            ["Expected rank sum (μ_W)", num(w.expectedW, 2)],
            ["Standard deviation (σ_W)", num(w.standardDeviationW, 3) + " (tie-adjusted)"],
            ["Continuity-corrected z-score", num(w.zStatistic, 3)],
            ["Effect size (Rank-biserial r_rb)", `${num(w.rankBiserialCorrelation, 3)} (${w.effectStrength} effect)`],
            ["Hodges-Lehmann location shift", `${w.hodgesLehmannEstimate >= 0 ? "+" : "−"}${inr(Math.abs(w.hodgesLehmannEstimate))}/kg`],
            ["Significance level (α)", "0.05"],
            ["Decision", w.decision],
          ]} />

          <Note title="Interpretation">{w.interpretation}</Note>
          <Note title="Assumptions and methodology">{w.assumptionNote}</Note>
        </div> : null}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- 5. Kruskal-Wallis H Test */
function KruskalSection({ commodity }: { commodity: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [aggregation, setAggregation] = useState<"monthly_median" | "monthly_mean" | "daily">("monthly_median");
  const { data: k, loading, error } = useApi<any>(apiUrl("/statistical-tests/kruskal-wallis", { commodity, market, aggregation }));

  return (
    <div className="stack">
      <Card title="5. Kruskal–Wallis H Test — Year-Wise Food Price Comparison (2019–2024)"
        sub={`Non-parametric multi-group comparison: Do food price distributions for ${commodity} differ significantly across 2019–2024? Evaluates whether prices changed structurally across the six-year period using rank sums.`}
        right={
          <div className="row no-print" style={{ gap: 12 }}>
            <MarketPick market={market} onChange={setMarket} />
            <Segmented value={aggregation} onChange={setAggregation} options={[
              { value: "monthly_median", label: "Monthly medians (Recommended: independent)" },
              { value: "monthly_mean", label: "Monthly means" },
              { value: "daily", label: "Daily records" },
            ]} />
          </div>
        }>

        {error ? <ErrorBox message={error} /> : loading && !k ? <Spinner /> : k ? <div className="stack">
          <div className="grid g4">
            <Kpi label="Observations (N)" value={int(k.n)} sub={`Across ${k.k} calendar years`} />
            <Kpi label="Kruskal-Wallis H" value={num(k.hTieCorrected, 2)} sub={`df = ${k.df}${k.hStatistic !== k.hTieCorrected ? ` (raw H = ${num(k.hStatistic, 2)})` : ""}`} />
            <Kpi label="p-value" value={pLabel(k.pValue)} sub={badge(k.significant)} />
            <Kpi label="Effect size (ε²)" value={num(k.epsilonSquared, 3)} sub={`${k.effectStrength} effect (epsilon-squared)`} />
          </div>

          <Table columns={[
            { key: "year", label: "Year" },
            { key: "observations", label: "Observations (n)", render: (r: any) => int(r.observations) },
            { key: "meanRank", label: "Mean Rank (R̄)", render: (r: any) => (
              <span style={{ fontWeight: 600 }}>{num(r.meanRank, 1)}</span>
            )},
            { key: "expectedRank", label: "Expected Rank", render: (r: any) => num(r.expectedRank, 1) },
            { key: "median", label: "Median (₹/kg)", render: (r: any) => inr(r.median) },
            { key: "mean", label: "Mean (₹/kg)", render: (r: any) => inr(r.mean) },
            { key: "standardDeviation", label: "SD (₹/kg)", render: (r: any) => inr(r.standardDeviation) },
            { key: "iqr", label: "IQR (₹/kg)", render: (r: any) => inr(r.iqr) },
            { key: "range", label: "Range [Min – Max]", render: (r: any) => `${inr(r.min)} – ${inr(r.max)}` },
          ]} rows={k.groups} />

          <Steps items={[
            ["H₀ (Null hypothesis)", k.nullHypothesis],
            ["H₁ (Alternative hypothesis)", k.alternativeHypothesis],
            ["Degrees of freedom (df = k − 1)", `${k.df} (comparing ${k.k} years)`],
            ["Kruskal-Wallis H (tie-corrected)", num(k.hTieCorrected, 4)],
            ["Effect size (Epsilon-squared ε²)", `${num(k.epsilonSquared, 4)} (${k.effectStrength} effect size)`],
            ["Significance level (α)", "0.05"],
            ["Decision", k.decision],
          ]} />

          {k.pairwiseDunn && k.pairwiseDunn.length > 0 && (
            <Card title="Dunn's Post-Hoc Pairwise Comparisons (Bonferroni Corrected)"
              sub="Pairwise tests identify which specific calendar years differ significantly from each other. p-values are adjusted using the Bonferroni family-wise multiplier.">
              <Table columns={[
                { key: "pair", label: "Year Comparison", render: (r: any) => <b>{r.pair}</b> },
                { key: "diffMeanRank", label: "|Mean Rank Diff|", render: (r: any) => num(r.diffMeanRank, 2) },
                { key: "standardError", label: "Std. Error (SE)", render: (r: any) => num(r.standardError, 2) },
                { key: "zStatistic", label: "z-statistic", render: (r: any) => num(r.zStatistic, 3) },
                { key: "pValueUnadjusted", label: "p (unadjusted)", render: (r: any) => pLabel(r.pValueUnadjusted) },
                { key: "pValueAdjusted", label: "p (Bonferroni adj.)", render: (r: any) => pLabel(r.pValueAdjusted) },
                { key: "significant", label: "Significant (α=0.05)", render: (r: any) => badge(r.significant) },
              ]} rows={k.pairwiseDunn} />
            </Card>
          )}

          <Note title="Interpretation">{k.interpretation}</Note>
          <Note title="Assumptions and methodology">{k.assumptionNote}</Note>
        </div> : null}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- 6. Mann-Kendall Trend Test */
function MannKendallSection({ commodity, from, to }: { commodity: string; from: string; to: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [aggregation, setAggregation] = useState<"monthly_mean" | "monthly_median">("monthly_mean");
  const { data: m, loading, error } = useApi<any>(apiUrl("/statistical-tests/mann-kendall", { commodity, market, aggregation, from, to }));

  return (
    <div className="stack">
      <Card title="6. Mann–Kendall Trend Test — Monotonic Food Price Trend & Sen's Slope"
        sub={`Non-parametric time-series trend analysis: Are food prices for ${commodity} consistently increasing, decreasing, or stationary over time? Computes Kendall's S statistic, standardized Z, two-sided p-value, and Sen's slope rate of change.`}
        right={
          <div className="row no-print" style={{ gap: 12 }}>
            <MarketPick market={market} onChange={setMarket} />
            <Segmented value={aggregation} onChange={setAggregation} options={[
              { value: "monthly_mean", label: "Monthly means" },
              { value: "monthly_median", label: "Monthly medians" },
            ]} />
          </div>
        }>

        {error ? <ErrorBox message={error} /> : loading && !m ? <Spinner /> : m ? <div className="stack">
          <div className="banner" style={{ marginBottom: 12, backgroundColor: m.trend === "increasing" ? "rgba(239, 68, 68, 0.1)" : m.trend === "decreasing" ? "rgba(34, 197, 94, 0.1)" : "rgba(59, 130, 246, 0.08)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ fontSize: "1.4rem" }}>
                {m.trend === "increasing" ? "📈" : m.trend === "decreasing" ? "📉" : "⚖️"}
              </span>
              <div>
                <b>{m.trendLabel}</b> &nbsp;•&nbsp;
                <span className="muted">
                  Sen's slope: {m.sensSlopeMonthly >= 0 ? "+" : "−"}{inr(Math.abs(m.sensSlopeMonthly))}/month ({m.sensSlopeAnnual >= 0 ? "+" : "−"}{inr(Math.abs(m.sensSlopeAnnual))}/year annualized)
                </span>
              </div>
            </div>
          </div>

          <div className="grid g4">
            <Kpi label="Observations (N)" value={int(m.n)} sub={`${m.from} to ${m.to}`} />
            <Kpi label="Kendall's S" value={int(m.sStatistic)} sub={`τ = ${num(m.tau, 3)}`} />
            <Kpi label="Standardized Z" value={num(m.zStatistic, 3)} sub={`p = ${pLabel(m.pValue)}`} />
            <Kpi label="Sen's Slope" value={`${m.sensSlopeMonthly >= 0 ? "+" : "−"}${inr(Math.abs(m.sensSlopeMonthly))}/mo`} sub={badge(m.significant)} />
          </div>

          <Steps items={[
            ["H₀ (Null hypothesis)", m.nullHypothesis],
            ["H₁ (Alternative hypothesis)", m.alternativeHypothesis],
            ["Time horizon", `${int(m.n)} monthly points from ${m.from} to ${m.to}`],
            ["Kendall's S statistic", int(m.sStatistic)],
            ["Variance of S (tie-adjusted)", num(m.varS, 2)],
            ["Standard deviation (σ_S)", num(m.standardDeviationS, 3)],
            ["Continuity-corrected z-score", num(m.zStatistic, 3)],
            ["Kendall's rank correlation (τ)", num(m.tau, 3)],
            ["Sen's slope (monthly rate)", `${m.sensSlopeMonthly >= 0 ? "+" : "−"}${inr(Math.abs(m.sensSlopeMonthly))}/kg per month`],
            ["Sen's slope (annualized rate)", `${m.sensSlopeAnnual >= 0 ? "+" : "−"}${inr(Math.abs(m.sensSlopeAnnual))}/kg per year`],
            ["Sen's line intercept", inr(m.intercept) + "/kg"],
            ["Significance level (α)", "0.05"],
            ["Decision", m.decision],
          ]} />

          <Card title="Monthly Price Series and Fitted Sen's Non-Parametric Trend" sub="Chronological monthly price values and corresponding Sen's trend line values.">
            <div style={{ maxHeight: 360, overflowY: "auto" }}>
              <Table columns={[
                { key: "index", label: "Month #" },
                { key: "ym", label: "Year-Month" },
                { key: "price", label: `Observed Price (${m.aggregation === "monthly_mean" ? "Mean" : "Median"} ₹/kg)`, render: (r: any) => inr(r.price) },
                { key: "fitted", label: "Sen's Trend Line (₹/kg)", render: (r: any) => inr(r.fitted) },
                { key: "residual", label: "Deviation (Obs − Trend)", render: (r: any) => {
                  const dev = r.price - r.fitted;
                  return <span style={{ color: dev > 0 ? "var(--red)" : dev < 0 ? "var(--green-700)" : "inherit" }}>{dev >= 0 ? "+" : "−"}{inr(Math.abs(dev))}</span>;
                }},
              ]} rows={m.timeSeries} />
            </div>
          </Card>

          <Note title="Interpretation">{m.interpretation}</Note>
          <Note title="Assumptions and methodology">{m.assumptionNote}</Note>
        </div> : null}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- 7. Friedman Test */
function FriedmanSection({ commodity }: { commodity: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [aggregation, setAggregation] = useState<"monthly_mean" | "monthly_median">("monthly_mean");
  const [presetYears, setPresetYears] = useState<string>("all");
  const yearsParam = presetYears === "2019-2023" ? "2019,2020,2021,2022,2023" : presetYears === "2019-2022" ? "2019,2020,2021,2022" : undefined;
  const { data: f, loading, error } = useApi<any>(apiUrl("/statistical-tests/friedman", { commodity, market, aggregation, years: yearsParam }));

  return (
    <div className="stack">
      <Card title="7. Friedman Test — Non-Parametric Repeated-Measures Block Comparison"
        sub={`Do food prices for ${commodity} differ significantly across different calendar years when controlling for seasonal calendar months? Treats each calendar month as a matching block.`}
        right={
          <div className="row no-print" style={{ gap: 12 }}>
            <MarketPick market={market} onChange={setMarket} />
            <Segmented value={aggregation} onChange={setAggregation} options={[
              { value: "monthly_mean", label: "Monthly means" },
              { value: "monthly_median", label: "Monthly medians" },
            ]} />
            <Segmented value={presetYears} onChange={setPresetYears} options={[
              { value: "all", label: "All Years (2019–2024, 8 Common Mos)" },
              { value: "2019-2023", label: "2019–2023 (12 Complete Mos)" },
              { value: "2019-2022", label: "2019–2022 (4-Year Match)" },
            ]} />
          </div>
        }>

        {error ? <ErrorBox message={error} /> : loading && !f ? <Spinner /> : f ? <div className="stack">
          <div className="grid g4">
            <Kpi label="Matched Blocks (Months)" value={int(f.blocks)} sub={`Across ${f.k} calendar years`} />
            <Kpi label="Friedman Statistic (Q)" value={num(f.qTieCorrected, 2)} sub={`df = ${f.df} (tie-corrected)`} />
            <Kpi label="p-value" value={pLabel(f.pValue)} sub={badge(f.significant)} />
            <Kpi label="Kendall's W" value={num(f.kendallsW, 3)} sub={`${f.concordanceStrength} concordance`} />
          </div>

          <Card title="Yearly Price Ranks Across Matched Months" sub="Ranks range from 1 (lowest price within the month) to k (highest price within the month).">
            <Table columns={[
              { key: "year", label: "Calendar Year" },
              { key: "meanRank", label: "Mean Rank (R̄_j)", render: (r: any) => <span style={{ fontWeight: 700 }}>{num(r.meanRank, 2)}</span> },
              { key: "rankSum", label: "Rank Sum (R_j)", render: (r: any) => num(r.rankSum, 1) },
              { key: "medianPrice", label: "Median Price (₹/kg)", render: (r: any) => inr(r.medianPrice) },
              { key: "meanPrice", label: "Mean Price (₹/kg)", render: (r: any) => inr(r.meanPrice) },
              { key: "range", label: "Price Range [Min – Max]", render: (r: any) => `${inr(r.minPrice)} – ${inr(r.maxPrice)}` },
            ]} rows={f.yearRanks} />
          </Card>

          <Card title="Monthly Matching Matrix (Blocks × Treatments)" sub={`Prices and within-month assigned ranks for each calendar month across the ${f.k} evaluated years.`}>
            <div style={{ maxHeight: 360, overflowY: "auto" }}>
              <Table columns={[
                { key: "monthName", label: "Calendar Month (Block)" },
                ...f.selectedYears.map((y: number) => ({
                  key: "y" + y,
                  label: `${y} Price (Rank)`,
                  render: (r: any) => (
                    <span>
                      {inr(r.prices[y])} <span className="small muted">({num(r.ranks[y], 1)})</span>
                    </span>
                  ),
                })),
              ]} rows={f.matrix} />
            </div>
          </Card>

          <Steps items={[
            ["H₀ (Null hypothesis)", f.nullHypothesis],
            ["H₁ (Alternative hypothesis)", f.alternativeHypothesis],
            ["Matching blocks (b)", `${f.blocks} common calendar months (${f.commonMonths.join(", ")})`],
            ["Treatments (k)", `${f.k} years (${f.selectedYears.join(", ")})`],
            ["Friedman statistic (raw Q)", num(f.qStatistic, 3)],
            ["Friedman statistic (tie-corrected Q)", num(f.qTieCorrected, 3)],
            ["Degrees of freedom (df = k − 1)", f.df],
            ["Kendall's coefficient of concordance (W)", `${num(f.kendallsW, 3)} (${f.concordanceStrength} concordance)`],
            ["Significance level (α)", "0.05"],
            ["Decision", f.decision],
          ]} />

          {f.pairwiseComparisons && f.pairwiseComparisons.length > 0 && (
            <Card title="Pairwise Post-Hoc Comparisons (Conover-Nemenyi with Bonferroni Correction)"
              sub="Determines which specific pairs of years have significantly different rank distributions.">
              <Table columns={[
                { key: "pair", label: "Year Pair", render: (r: any) => <b>{r.pair}</b> },
                { key: "diffMeanRank", label: "|Mean Rank Diff|", render: (r: any) => num(r.diffMeanRank, 2) },
                { key: "standardError", label: "Std. Error (SE)", render: (r: any) => num(r.standardError, 3) },
                { key: "zStatistic", label: "z-statistic", render: (r: any) => num(r.zStatistic, 3) },
                { key: "pValueUnadjusted", label: "p (unadjusted)", render: (r: any) => pLabel(r.pValueUnadjusted) },
                { key: "pValueAdjusted", label: "p (Bonferroni adj.)", render: (r: any) => pLabel(r.pValueAdjusted) },
                { key: "significant", label: "Significant (α=0.05)", render: (r: any) => badge(r.significant) },
              ]} rows={f.pairwiseComparisons} />
            </Card>
          )}

          <Note title="Interpretation">{f.interpretation}</Note>
          <Note title="Assumptions and methodology">{f.assumptionNote}</Note>
        </div> : null}
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- 8. Levene's Test */
function LeveneSection({ commodity }: { commodity: string }) {
  const [market, setMarket] = useState<"retail" | "wholesale">("retail");
  const [variant, setVariant] = useState<"brown_forsythe" | "classic_levene">("brown_forsythe");
  const [aggregation, setAggregation] = useState<"monthly_mean" | "monthly_median" | "daily">("monthly_mean");
  const { data: lev, loading, error } = useApi<any>(apiUrl("/statistical-tests/levene", { commodity, market, variant, aggregation }));

  return (
    <div className="stack">
      <Card title="8. Levene's Test for Equality of Variances — Food Price Volatility Across Years"
        sub={`Does food price volatility (dispersion / variance) differ significantly across calendar years for ${commodity}? Uses the Brown-Forsythe median-centered variance test (recommended for non-normal price distributions).`}
        right={
          <div className="row no-print" style={{ gap: 12 }}>
            <MarketPick market={market} onChange={setMarket} />
            <Segmented value={variant} onChange={setVariant} options={[
              { value: "brown_forsythe", label: "Brown-Forsythe (Median-centered)" },
              { value: "classic_levene", label: "Classic Levene (Mean-centered)" },
            ]} />
            <Segmented value={aggregation} onChange={setAggregation} options={[
              { value: "monthly_mean", label: "Monthly means" },
              { value: "monthly_median", label: "Monthly medians" },
              { value: "daily", label: "Daily records" },
            ]} />
          </div>
        }>

        {error ? <ErrorBox message={error} /> : loading && !lev ? <Spinner /> : lev ? <div className="stack">
          <div className="grid g4">
            <Kpi label="Groups & Total Obs" value={`${lev.k} years`} sub={`Total N = ${int(lev.n)}`} />
            <Kpi label="Levene Statistic (W)" value={num(lev.wStatistic, 2)} sub={`df = (${lev.df1}, ${lev.df2})`} />
            <Kpi label="p-value" value={pLabel(lev.pValue)} sub={badge(lev.significant)} />
            <Kpi label="Highest Volatility Year" value={lev.mostVolatileYear} sub={`Lowest: ${lev.leastVolatileYear}`} />
          </div>

          <Table columns={[
            { key: "year", label: "Calendar Year" },
            { key: "observations", label: "Observations (n)", render: (r: any) => int(r.observations) },
            { key: "mean", label: "Mean (₹/kg)", render: (r: any) => inr(r.mean) },
            { key: "median", label: "Median (₹/kg)", render: (r: any) => inr(r.median) },
            { key: "standardDeviation", label: "Std. Deviation (₹/kg)", render: (r: any) => <span style={{ fontWeight: 600 }}>{inr(r.standardDeviation)}</span> },
            { key: "variance", label: "Variance (s²)", render: (r: any) => num(r.variance, 2) },
            { key: "mad", label: "MAD (₹/kg)", render: (r: any) => inr(r.mad) },
            { key: "meanDeviation", label: "Mean |Dev| (z̄)", render: (r: any) => inr(r.meanDeviation) },
            { key: "cv", label: "CV (%)", render: (r: any) => `${num(r.cv, 1)}%` },
            { key: "range", label: "Range [Min – Max]", render: (r: any) => `${inr(r.min)} – ${inr(r.max)}` },
          ]} rows={lev.groups} />

          <Steps items={[
            ["H₀ (Null hypothesis)", lev.nullHypothesis],
            ["H₁ (Alternative hypothesis)", lev.alternativeHypothesis],
            ["Test variant", lev.variantName],
            ["Degrees of freedom (df₁, df₂)", `(${lev.df1}, ${lev.df2})`],
            ["Sum of squares between deviations (SSB)", num(lev.ssBetween, 2)],
            ["Sum of squares within deviations (SSW)", num(lev.ssWithin, 2)],
            ["Mean square between (MSB)", num(lev.msBetween, 2)],
            ["Mean square within (MSW)", num(lev.msWithin, 2)],
            ["Levene test statistic (W)", num(lev.wStatistic, 4)],
            ["Significance level (α)", "0.05"],
            ["Decision", lev.decision],
          ]} />

          <Note title="Interpretation">{lev.interpretation}</Note>
          <Note title="Assumptions and methodology">{lev.assumptionNote}</Note>
        </div> : null}
      </Card>
    </div>
  );
}
