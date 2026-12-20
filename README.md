# Gujarat Food Price Analysis

Historical retail and wholesale food-price analysis across 22 commodities in Gujarat, India (January 2019 – August 2024).
State-level data only (no district-level observations). Historical records, not live prices; the latest observation is August 2024.

## Run it
Requires **Node.js 22.13 or newer** (uses the built-in `node:sqlite`).

```bash
npm install          # only needed to rebuild or typecheck (dev tools + React)
npm run build        # bundles backend -> dist/server.mjs and frontend -> dist/public
npm start            # http://localhost:3000   (PORT=8080 npm start to change the port)
```

`dist/` is included, so `node dist/server.mjs` also runs immediately with no install.

Other scripts: `npm test` (26 automated tests, runs against a temporary DB), `npm run typecheck`.

## Database
- File: `data/gujarat_food_prices.db` (SQLite, persistent).
- On startup the server creates the schema and seeds from the bundled files in `backend/resources/` only if the DB is empty or incomplete. Restarts never re-import or duplicate rows. A damaged or partial seed is detected and re-imported in a single transaction.
- Tables: `retail_prices`, `wholesale_prices`, `matched_comparison`, `dataset_metadata`.
- Missing prices are NULL, never 0. Wholesale keeps the original INR/quintal value (`price`) and `price_inr_per_kg` = price / 100. The 44 retail rows flagged as duplicate date+commodity are kept.
- Total observations = retail + wholesale. The matched table is a derived comparison and is never added to the total.

## API (all GET)
| Endpoint | Purpose |
|---|---|
| `/api/health` | Status, DB path, seed report |
| `/api/overview` | Totals, averages, top/bottom commodities, trend, data quality + validation |
| `/api/commodities` | The 22 commodities with coverage |
| `/api/commodities/:name/analysis?from&to` | Full statistics for one commodity |
| `/api/trends?commodity&from&to&granularity=daily\|monthly\|quarterly\|yearly\|seasonal` | Trend series |
| `/api/statistics?commodity&from&to` | Descriptive stats, correlation, yearly/monthly tables, interpretations |
| `/api/statistics/correlations?from&to` | Retail–wholesale Pearson r, all commodities |
| `/api/volatility?market=retail\|wholesale&from&to` | CV% ranking (Low < 10%, Moderate 10–25%, High ≥ 25%) |
| `/api/outliers?commodity&market&k=1.5\|3&from&to` | IQR outliers |
| `/api/reports?commodities=a,b\|all&from&to` | Report: summaries, findings, monthly table |
| `/api/export/csv?dataset=records\|summary\|monthly&commodities&from&to` | CSV download |
| `/api/export/json?commodities&from&to&includeRecords=true` | JSON download |

Dates are `YYYY-MM-DD`. Invalid input returns JSON `{ "error": "..." }` with 400/404. All SQL is parameterized; table names come from a fixed whitelist.

## Layout
```
backend/src      csv.ts  db.ts  stats.ts  queries.ts  validate.ts  server.ts
backend/resources  bundled source CSVs + audit JSON
frontend/src     App.tsx  api.ts  ui.tsx  charts.tsx  styles.css  pages/*
scripts          build.mjs  test.mjs
tests            api.test.ts
data             gujarat_food_prices.db
```

## Academic features
- **Reports -> Methodology:** nine numbered sections (source, coverage, cleaning/validation, missing values, duplicates, wholesale conversion, statistical calculations, time-series analysis, report generation/export). Figures are pulled live from the API.
- **Reports -> Data Quality Summary:** whole-dataset counts checked against the audit file (retail 44,550; wholesale 41,338; total 85,888; missing 70 / 795; flagged duplicates 44 / 0; matched rows 40,436, not added to the total).
- **Statistical Analysis:** correlation panel (coefficient, Pearson method, matched n, interpretation, positive/negative/weak/strong guide, not causation) and short explanations under standard deviation, CV, IQR outliers and volatility.
- **Sample sizes:** `n` is shown with averages, correlations, volatility, yearly/monthly tables and reports, and updates with the commodity and date filters.
- Correlation method is Pearson only (Spearman is not implemented).

## Statistical visualizations
| Chart | Where | Endpoint |
|---|---|---|
| Retail vs wholesale scatter plot (+ conditional regression line) | Statistical Analysis -> Retail vs Wholesale | `/api/charts/scatter?commodity&from&to` |
| Price distribution box plot (retail vs wholesale; by year) | Statistical Analysis -> Box plot | `/api/charts/boxplot?commodity&group=market\|year&market&from&to` |
| Year-on-year price change (annual averages + like-for-like) | Statistical Analysis -> Monthly & yearly | `/api/charts/yoy?commodity&from&to` |
| Monthly seasonal pattern by year (price or index) | Price Trends -> Seasonal | `/api/charts/seasonal-years?commodity&market&from&to` |
| Retail-wholesale price gap trend (paired, with unmatched counts) | Price Trends -> Retail vs Wholesale | `/api/charts/gap-trend?commodity&from&to` |

Every chart has a **PNG** download button (renders the chart with its title, legend, n, date range and source footer). Missing values stay blank (never 0, never interpolated). Paired statistics use only matched dates.

## Notes
- PDF: use **Print / Save as PDF** on the Reports page (browser print dialog -> Save as PDF).
- The wholesale source has no records for Apr–Jul 2023; charts show a gap there and nothing is estimated.
- Volatility (CV) is computed on raw prices, so it includes long-run price change as well as short-term swings.


## Statistical Tests page (inferential statistics)

A dedicated **Statistical Tests** page (sidebar, χ icon) holds five separate sections. Commodity and date filters apply across the page; significance level is α = 0.05 throughout.

| Section | Test | What it asks |
|---|---|---|
| 1. Hypothesis Test | **Paired t-test** | Is the mean retail − wholesale price gap (same-date matched pairs) different from 0? |
| 1. Hypothesis Test | **Two-sample Welch t-test** | Did the mean price differ between two chosen calendar years? (also gives Cohen's d) |
| 2. One-Way ANOVA | **One-way ANOVA** | Does the mean price differ across Winter, Summer, Monsoon and Post-monsoon? (F, p, ANOVA table, η²) |
| 3. Chi-Square Test | **Chi-square test of independence** | Is price level (Low/Medium/High terciles) associated with season or year? (χ², df, p, Cramér's V, expected counts, residuals) |
| 4. Wilcoxon Signed-Rank Test | **Wilcoxon signed-rank test** | Did food prices change after COVID-19? Pre-COVID (Jan 2019 – Feb 2020) vs Post-COVID (Mar 2020 – Dec 2021) matched comparison (W, W⁺, W⁻, z, p, rank-biserial r_rb, Hodges-Lehmann shift, monthly pairs table). Matched monthly medians control for agricultural seasonality and remove serial correlation. |
| 5. Kruskal–Wallis H Test | **Kruskal–Wallis H test** | Do food price distributions differ significantly across 2019–2024? Compares all 6 calendar years non-parametrically using rank sums (H, df, p, epsilon-squared ε², yearly ranks table, Dunn's post-hoc pairwise tests with Bonferroni adjustment). Monthly medians resolve temporal dependence. |

Every result shows H₀/H₁, the test statistic, degrees of freedom, p-value, decision, a plain-language interpretation and assumption notes. All distribution and p-value algorithms (Student-t, F, chi-square, Wilcoxon with tie & continuity correction, and Kruskal-Wallis with tie correction) are implemented in `backend/src/hypothesis.ts` and verified against SciPy.

API (all GET, optional `from`/`to`):

- `/api/statistical-tests/paired-t?commodity=Tomato`
- `/api/statistical-tests/two-sample-t?commodity=Tomato&market=retail&yearA=2019&yearB=2023`
- `/api/statistical-tests/anova?commodity=Tomato&market=retail`
- `/api/statistical-tests/chi-square?commodity=Tomato&market=retail&by=season|year`
- `/api/statistical-tests/wilcoxon?commodity=Tomato&market=retail|wholesale&matching=calendar_month|sequential`
- `/api/statistical-tests/kruskal-wallis?commodity=Tomato&market=retail|wholesale&aggregation=monthly_median|monthly_mean|daily&years=2019,2020,2021,2022,2023,2024`

Caution on temporal dependence: daily time-series prices are serially correlated; Tests 4 and 5 utilize monthly aggregation (monthly medians) to ensure valid inferential independence as recommended.

After changing the code run `npm install`, `npm run build`, `npm test`, `npm start`.
