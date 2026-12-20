/** Statistical helpers. All functions ignore nothing: callers must pass clean numeric arrays. */

export interface Descriptive {
  count: number;
  mean: number | null;
  median: number | null;
  mode: number | null;
  modeCount: number | null;
  modeMeaningful: boolean;
  min: number | null;
  max: number | null;
  range: number | null;
  variance: number | null;
  stdDev: number | null;
  q1: number | null;
  q3: number | null;
  iqr: number | null;
  cv: number | null;
  skewness: number | null;
  kurtosis: number | null;
}

export const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
export const mean = (a: number[]) => (a.length ? sum(a) / a.length : null);

/** Linear-interpolation quantile (R type 7 / NumPy default) on a sorted array. */
export function quantileSorted(s: number[], p: number): number | null {
  if (!s.length) return null;
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

/** Sample variance (n-1). */
export function variance(a: number[], m = mean(a)): number | null {
  if (a.length < 2 || m === null) return null;
  return a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1);
}

export function describe(values: number[]): Descriptive {
  const n = values.length;
  const empty: Descriptive = {
    count: 0, mean: null, median: null, mode: null, modeCount: null, modeMeaningful: false,
    min: null, max: null, range: null, variance: null, stdDev: null, q1: null, q3: null,
    iqr: null, cv: null, skewness: null, kurtosis: null,
  };
  if (!n) return empty;
  const s = [...values].sort((x, y) => x - y);
  const m = sum(s) / n;
  const v = variance(s, m);
  const sd = v === null ? null : Math.sqrt(v);
  const q1 = quantileSorted(s, 0.25)!;
  const q3 = quantileSorted(s, 0.75)!;
  // Mode: most frequent value (prices are recorded at fixed precision so repeats are real).
  const freq = new Map<number, number>();
  for (const x of s) freq.set(x, (freq.get(x) ?? 0) + 1);
  let mode: number | null = null;
  let modeCount = 0;
  for (const [x, c] of freq) if (c > modeCount || (c === modeCount && mode !== null && x < mode)) { mode = x; modeCount = c; }
  // "Meaningful" only if the top value repeats and is not a trivial tie of everything.
  const modeMeaningful = modeCount >= 3 && modeCount / n >= 0.02 && freq.size < n;
  // Population-moment skewness / excess kurtosis (g1, g2), standard descriptive definitions.
  let skew: number | null = null;
  let kurt: number | null = null;
  if (n >= 3) {
    const m2 = s.reduce((a, x) => a + (x - m) ** 2, 0) / n;
    const m3 = s.reduce((a, x) => a + (x - m) ** 3, 0) / n;
    const m4 = s.reduce((a, x) => a + (x - m) ** 4, 0) / n;
    if (m2 > 0) { skew = m3 / m2 ** 1.5; kurt = m4 / m2 ** 2 - 3; }
  }
  return {
    count: n, mean: m, median: quantileSorted(s, 0.5), mode, modeCount, modeMeaningful,
    min: s[0], max: s[n - 1], range: s[n - 1] - s[0], variance: v, stdDev: sd, q1, q3, iqr: q3 - q1,
    cv: sd !== null && m !== 0 ? (sd / Math.abs(m)) * 100 : null, skewness: skew, kurtosis: kurt,
  };
}

export function pearson(x: number[], y: number[]): { r: number | null; n: number } {
  const n = Math.min(x.length, y.length);
  if (n < 3) return { r: null, n };
  const mx = sum(x) / n, my = sum(y) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx, dy = y[i] - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return { r: null, n };
  return { r: sxy / Math.sqrt(sxx * syy), n };
}

export interface OutlierResult {
  q1: number | null; q3: number | null; iqr: number | null;
  lowerFence: number | null; upperFence: number | null; multiplier: number;
}
export function iqrFences(values: number[], k = 1.5): OutlierResult {
  const s = [...values].sort((a, b) => a - b);
  const q1 = quantileSorted(s, 0.25), q3 = quantileSorted(s, 0.75);
  if (q1 === null || q3 === null) return { q1, q3, iqr: null, lowerFence: null, upperFence: null, multiplier: k };
  const iqr = q3 - q1;
  return { q1, q3, iqr, lowerFence: q1 - k * iqr, upperFence: q3 + k * iqr, multiplier: k };
}

export const VOLATILITY_THRESHOLDS = { lowBelow: 10, highAtOrAbove: 25 } as const;
export type VolatilityLevel = "Low" | "Moderate" | "High";
export function volatilityLevel(cv: number | null): VolatilityLevel | null {
  if (cv === null) return null;
  if (cv < VOLATILITY_THRESHOLDS.lowBelow) return "Low";
  if (cv < VOLATILITY_THRESHOLDS.highAtOrAbove) return "Moderate";
  return "High";
}

export const CORRELATION_METHOD = "Pearson product-moment correlation (linear)";

/** Strength bands on |r|: >=0.9 very strong, >=0.7 strong, >=0.4 moderate, >=0.2 weak, otherwise very weak / none. */
export function correlationStrength(r: number | null): string | null {
  if (r === null) return null;
  const a = Math.abs(r);
  return a >= 0.9 ? "very strong" : a >= 0.7 ? "strong" : a >= 0.4 ? "moderate" : a >= 0.2 ? "weak" : "very weak or no";
}
export function correlationDirection(r: number | null): "positive" | "negative" | null {
  if (r === null) return null;
  return r >= 0 ? "positive" : "negative";
}

export function interpretCorrelation(r: number | null): string {
  if (r === null) return "Not enough paired observations to compute a correlation.";
  return `There is a ${correlationStrength(r)} ${correlationDirection(r)} linear relationship (r = ${r.toFixed(3)}): ` +
    (r >= 0.7 ? "retail and wholesale prices tend to move together." : r <= -0.7 ? "prices tend to move in opposite directions." : "the two series only partly move together.") +
    " Correlation describes association only; it does not show that one price causes the other.";
}

export function interpretSkewness(g: number | null): string {
  if (g === null) return "Skewness unavailable.";
  if (Math.abs(g) < 0.5) return "Distribution is roughly symmetric.";
  return g > 0 ? "Right-skewed: a tail of occasional high prices pulls the mean above the median." : "Left-skewed: a tail of occasional low prices pulls the mean below the median.";
}
export function interpretKurtosis(k: number | null): string {
  if (k === null) return "Kurtosis unavailable.";
  if (Math.abs(k) < 0.5) return "Tail weight is close to a normal distribution.";
  return k > 0 ? "Heavy-tailed (excess kurtosis > 0): extreme prices are more common than in a normal distribution." : "Light-tailed (excess kurtosis < 0): prices are spread evenly with few extremes.";
}
