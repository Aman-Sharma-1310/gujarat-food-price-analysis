import { useEffect, useRef, useState } from "react";
import { fmt, int } from "./api";

const FONT = "Inter, 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif";

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/).filter(Boolean); const lines: string[] = []; let cur = "";
  for (const w of words) { const t = cur ? cur + " " + w : w; if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t; }
  if (cur) lines.push(cur);
  return lines;
}

/** Export the SVG chart inside `container` as a PNG, with its card title, subtitle, legend, caption (n, dates) and a source footer. */
export function downloadChartPng(container: HTMLElement) {
  const svg = container.querySelector("svg"); if (!svg) return;
  const card = container.closest(".card");
  const title = card?.querySelector(".card-head h2")?.textContent?.trim() || "Gujarat Food Price Analysis";
  const sub = card?.querySelector(".card-sub")?.textContent?.trim() || "";
  const caption = container.querySelector(".chart-caption")?.textContent?.trim() || "";
  const legend = Array.from(card?.querySelectorAll(".legend span") ?? []).map((sp) => ({ text: sp.textContent?.trim() ?? "", color: (sp.querySelector("i") as HTMLElement | null)?.style.background || "#16a34a" }));
  const w = Number(svg.getAttribute("width")) || svg.clientWidth, h = Number(svg.getAttribute("height")) || svg.clientHeight;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg"); clone.setAttribute("width", String(w)); clone.setAttribute("height", String(h)); clone.setAttribute("font-family", FONT);
  const img = new Image();
  img.onload = () => {
    const pad = 20, scale = 2; const W = w + pad * 2;
    const meas = document.createElement("canvas").getContext("2d")!;
    meas.font = `12px ${FONT}`;
    const subLines = sub ? wrapLines(meas, sub, w) : [], capLines = caption ? wrapLines(meas, caption, w) : [];
    const footLines = wrapLines(meas, "Gujarat Food Price Analysis · Gujarat, India state-level data · historical, not live · wholesale converted from INR/quintal ÷ 100", w);
    const headH = 30 + subLines.length * 17 + (legend.length ? 26 : 0);
    const H = pad + headH + h + (capLines.length ? 8 + capLines.length * 17 : 0) + 14 + footLines.length * 15 + pad;
    const cv = document.createElement("canvas"); cv.width = W * scale; cv.height = H * scale;
    const ctx = cv.getContext("2d")!; ctx.scale(scale, scale); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
    let y = pad + 16; ctx.fillStyle = "#14532d"; ctx.font = `700 17px ${FONT}`; ctx.fillText(title, pad, y);
    ctx.font = `12px ${FONT}`; ctx.fillStyle = "#5b6b62"; for (const l of subLines) { y += 17; ctx.fillText(l, pad, y); }
    if (legend.length) { y += 24; let x = pad; for (const it of legend) { ctx.fillStyle = it.color; ctx.fillRect(x, y - 10, 12, 12); ctx.fillStyle = "#334155"; ctx.fillText(it.text, x + 17, y); x += 17 + ctx.measureText(it.text).width + 18; } }
    const top = pad + headH; ctx.drawImage(img, pad, top, w, h);
    y = top + h; ctx.fillStyle = "#334155"; ctx.font = `12px ${FONT}`;
    if (capLines.length) { y += 8; for (const l of capLines) { y += 17; ctx.fillText(l, pad, y - 3); } }
    y += 16; ctx.strokeStyle = "#e2e8e4"; ctx.beginPath(); ctx.moveTo(pad, y - 10); ctx.lineTo(W - pad, y - 10); ctx.stroke();
    ctx.fillStyle = "#8a9a91"; ctx.font = `11px ${FONT}`; for (const l of footLines) { ctx.fillText(l, pad, y + 2); y += 15; }
    cv.toBlob((blob) => {
      if (!blob) return; const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
      a.download = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70) + ".png";
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, "image/png");
  };
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(clone));
}

function ChartBar() {
  return <div className="chart-bar no-print"><button className="chart-dl" title="Download this chart as a PNG image" onClick={(e: { currentTarget: HTMLElement }) => downloadChartPng(e.currentTarget.closest(".chart") as HTMLElement)}>⬇ PNG</button></div>;
}
const Caption = ({ text }: { text?: string }) => (text ? <div className="chart-caption">{text}</div> : null);


function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(700);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth || 700);
    const ro = new ResizeObserver(() => setW(el.clientWidth || 700));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, w };
}

export interface Series { name: string; color: string; values: (number | null)[]; dashed?: boolean }

function niceScale(min: number, max: number, ticks = 5) {
  if (!(max > min)) { const p = Math.abs(min) || 1; min -= p * 0.5; max += p * 0.5; }
  const span = max - min, raw = span / ticks, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(+v.toFixed(10));
  return { lo, hi, ticks: out };
}

const M = { t: 12, r: 14, b: 34, l: 54 };

export function LineChart({ labels, series, height = 300, unit = "₹", decimals = 1, baseline, caption }: { labels: string[]; series: Series[]; height?: number; unit?: string; decimals?: number; baseline?: number; caption?: string }) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const vals = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  if (!vals.length || !labels.length) return <div ref={ref} className="chart" style={{ height }}><div className="center">No plottable values.</div></div>;
  const sc = niceScale(Math.min(...vals, ...(baseline !== undefined ? [baseline] : [])), Math.max(...vals, ...(baseline !== undefined ? [baseline] : [])));
  const iw = Math.max(w - M.l - M.r, 10), ih = height - M.t - M.b;
  const x = (i: number) => M.l + (labels.length === 1 ? iw / 2 : (i / (labels.length - 1)) * iw);
  const y = (v: number) => M.t + ih - ((v - sc.lo) / (sc.hi - sc.lo)) * ih;
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor(iw / 70))));
  const path = (vs: (number | null)[]) => {
    let d = "", pen = false;
    vs.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
    return d;
  };
  const onMove = (e: any) => {
    const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const px = e.clientX - rect.left - M.l;
    setHover(Math.min(labels.length - 1, Math.max(0, Math.round((px / iw) * (labels.length - 1)))));
  };
  const tipLeft = hover === null ? 0 : Math.min(Math.max(x(hover) + 12, 0), w - 180);
  return (
    <div ref={ref} className="chart">
      <ChartBar />
      <svg width={w} height={height} role="img" aria-label="Line chart" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {sc.ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={w - M.r} y1={y(t)} y2={y(t)} stroke="#e8eeea" />
            <text x={M.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#5b6b62">{unit}{fmt(t, t % 1 ? 1 : 0)}</text>
          </g>
        ))}
        {labels.map((l, i) => i % every === 0 && <text key={i} x={x(i)} y={height - 12} textAnchor="middle" fontSize="11" fill="#5b6b62">{l}</text>)}
        {baseline !== undefined && <line x1={M.l} x2={w - M.r} y1={y(baseline)} y2={y(baseline)} stroke="#94a3b8" strokeDasharray="4 4" />}
        {series.map((s) => <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dashed ? "5 4" : undefined} strokeLinejoin="round" />)}
        {labels.length <= 40 && series.map((s) => s.values.map((v, i) => v !== null && <circle key={s.name + i} cx={x(i)} cy={y(v)} r={2.6} fill={s.color} />))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={M.t} y2={M.t + ih} stroke="#94a3b8" strokeDasharray="3 3" />}
        {hover !== null && series.map((s) => s.values[hover] !== null && <circle key={s.name} cx={x(hover)} cy={y(s.values[hover]!)} r={4.5} fill="#fff" stroke={s.color} strokeWidth={2} />)}
      </svg>
      {hover !== null && (
        <div className="tip" style={{ left: tipLeft, top: 8 }}>
          <b>{labels[hover]}</b>
          {series.map((s) => <div key={s.name}><span style={{ color: s.color }}>●</span> {s.name}: <b style={{ display: "inline" }}>{s.values[hover] === null ? "no data" : unit + fmt(s.values[hover], decimals)}</b></div>)}
        </div>
      )}
      <Caption text={caption} />
    </div>
  );
}

export function BarChart({ labels, series, height = 280, unit = "₹", decimals = 1, baseline, caption, suffix = "" }: { labels: string[]; series: Series[]; height?: number; unit?: string; decimals?: number; baseline?: number; caption?: string; suffix?: string }) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const vals = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  if (!vals.length) return <div ref={ref} className="chart" style={{ height }}><div className="center">No plottable values.</div></div>;
  const sc = niceScale(Math.min(0, ...vals), Math.max(0, ...vals));
  const iw = Math.max(w - M.l - M.r, 10), ih = height - M.t - M.b;
  const gw = iw / labels.length, bw = Math.max(2, Math.min(34, (gw * 0.8) / series.length));
  const y = (v: number) => M.t + ih - ((v - sc.lo) / (sc.hi - sc.lo)) * ih;
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor(iw / 62))));
  const tipLeft = hover === null ? 0 : Math.min(Math.max(M.l + gw * (hover + 0.5) + 10, 0), w - 180);
  return (
    <div ref={ref} className="chart">
      <ChartBar />
      <svg width={w} height={height} role="img" aria-label="Bar chart" onMouseLeave={() => setHover(null)}>
        {sc.ticks.map((t) => (
          <g key={t}><line x1={M.l} x2={w - M.r} y1={y(t)} y2={y(t)} stroke="#e8eeea" /><text x={M.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#5b6b62">{unit}{fmt(t, t % 1 ? 1 : 0)}{suffix}</text></g>
        ))}
        {labels.map((l, i) => (
          <g key={i} onMouseEnter={() => setHover(i)}>
            <rect x={M.l + gw * i} y={M.t} width={gw} height={ih} fill={hover === i ? "rgba(22,163,74,.07)" : "transparent"} />
            {series.map((s, si) => {
              const v = s.values[i]; if (v === null) return null;
              const bx = M.l + gw * i + (gw - bw * series.length) / 2 + si * bw;
              return <rect key={si} x={bx} y={Math.min(y(v), y(0))} width={bw - 1} height={Math.max(1, Math.abs(y(v) - y(0)))} fill={s.color} rx={2} />;
            })}
            {i % every === 0 && <text x={M.l + gw * (i + 0.5)} y={height - 12} textAnchor="middle" fontSize="11" fill="#5b6b62">{l}</text>}
          </g>
        ))}
        {baseline !== undefined && <line x1={M.l} x2={w - M.r} y1={y(baseline)} y2={y(baseline)} stroke="#475569" strokeDasharray="4 4" />}
      </svg>
      {hover !== null && (
        <div className="tip" style={{ left: tipLeft, top: 8 }}>
          <b>{labels[hover]}</b>
          {series.map((s) => <div key={s.name}><span style={{ color: s.color }}>●</span> {s.name}: <b style={{ display: "inline" }}>{s.values[hover] === null ? "no data" : unit + fmt(s.values[hover], decimals) + suffix}</b></div>)}
        </div>
      )}
      <Caption text={caption} />
    </div>
  );
}

// ----------------------------------------------------------------------- scatter
export interface ScatterProps { points: [string, number, number][]; line?: { slope: number; intercept: number } | null; height?: number; xLabel: string; yLabel: string; caption?: string }
export function ScatterChart({ points, line, height = 400, xLabel, yLabel, caption }: ScatterProps) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length) return <div ref={ref} className="chart" style={{ height }}><div className="center">No matched observations.</div></div>;
  const all = points.flatMap((p) => [p[1], p[2]]);
  const sc = niceScale(Math.min(...all), Math.max(...all), 6);
  const L = 62, R = 16, T = 12, B = 50;
  const iw = Math.max(w - L - R, 10), ih = height - T - B;
  const x = (v: number) => L + ((v - sc.lo) / (sc.hi - sc.lo)) * iw, y = (v: number) => T + ih - ((v - sc.lo) / (sc.hi - sc.lo)) * ih;
  const onMove = (e: any) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = -1, bd = 14 * 14;
    points.forEach((p, i) => { const d = (x(p[2]) - mx) ** 2 + (y(p[1]) - my) ** 2; if (d < bd) { bd = d; best = i; } });
    setHover(best >= 0 ? best : null);
  };
  const hp = hover === null ? null : points[hover];
  return (
    <div ref={ref} className="chart">
      <ChartBar />
      <svg width={w} height={height} role="img" aria-label="Scatter plot of matched retail and wholesale prices" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {sc.ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={w - R} y1={y(t)} y2={y(t)} stroke="#e8eeea" /><line x1={x(t)} x2={x(t)} y1={T} y2={T + ih} stroke="#f0f4f1" />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#5b6b62">₹{fmt(t, t % 1 ? 1 : 0)}</text>
            <text x={x(t)} y={T + ih + 16} textAnchor="middle" fontSize="11" fill="#5b6b62">₹{fmt(t, t % 1 ? 1 : 0)}</text>
          </g>
        ))}
        <line x1={x(sc.lo)} y1={y(sc.lo)} x2={x(sc.hi)} y2={y(sc.hi)} stroke="#94a3b8" strokeDasharray="5 4" strokeWidth={1.5} />
        {points.map((p, i) => <circle key={i} cx={x(p[2])} cy={y(p[1])} r={3} fill="#16a34a" fillOpacity={0.4} />)}
        {line && (() => {
          const xs = points.map((p) => p[2]); const x0 = Math.min(...xs), x1 = Math.max(...xs);
          return <line x1={x(x0)} y1={y(line.intercept + line.slope * x0)} x2={x(x1)} y2={y(line.intercept + line.slope * x1)} stroke="#14532d" strokeWidth={2.2} />;
        })()}
        {hp && <circle cx={x(hp[2])} cy={y(hp[1])} r={5.5} fill="#fff" stroke="#14532d" strokeWidth={2} />}
        <text x={L + iw / 2} y={height - 8} textAnchor="middle" fontSize="12" fontWeight="600" fill="#334155">{xLabel}</text>
        <text transform={`translate(14 ${T + ih / 2}) rotate(-90)`} textAnchor="middle" fontSize="12" fontWeight="600" fill="#334155">{yLabel}</text>
      </svg>
      {hp && (
        <div className="tip" style={{ left: Math.min(Math.max(x(hp[2]) + 12, 0), w - 190), top: Math.max(y(hp[1]) - 70, 4) }}>
          <b>{hp[0]}</b><div>Retail: <b style={{ display: "inline" }}>₹{fmt(hp[1], 2)}/kg</b></div><div>Wholesale: <b style={{ display: "inline" }}>₹{fmt(hp[2], 2)}/kg</b></div><div>Gap: ₹{fmt(hp[1] - hp[2], 2)}/kg</div>
        </div>
      )}
      <Caption text={caption} />
    </div>
  );
}

// ---------------------------------------------------------------------- box plot
export interface BoxGroup { label: string; n: number; min: number | null; q1: number | null; median: number | null; q3: number | null; whiskerLow: number | null; whiskerHigh: number | null; outliers: { value: number; count: number }[]; outlierCount: number; color?: string; note?: string }
export function BoxPlotChart({ groups, height = 380, caption }: { groups: BoxGroup[]; height?: number; caption?: string }) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const live = groups.filter((g) => g.n > 0 && g.q1 !== null);
  if (!live.length) return <div ref={ref} className="chart" style={{ height }}><div className="center">No observations.</div></div>;
  const vals = live.flatMap((g) => [g.whiskerLow!, g.whiskerHigh!, ...g.outliers.map((o) => o.value)]);
  const sc = niceScale(Math.min(...vals), Math.max(...vals));
  const L = 58, R = 14, T = 12, B = 54, iw = Math.max(w - L - R, 10), ih = height - T - B;
  const band = iw / groups.length, bw = Math.max(14, Math.min(70, band * 0.5));
  const y = (v: number) => T + ih - ((v - sc.lo) / (sc.hi - sc.lo)) * ih;
  const hg = hover === null ? null : groups[hover];
  return (
    <div ref={ref} className="chart">
      <ChartBar />
      <svg width={w} height={height} role="img" aria-label="Box plot" onMouseLeave={() => setHover(null)}>
        {sc.ticks.map((t) => <g key={t}><line x1={L} x2={w - R} y1={y(t)} y2={y(t)} stroke="#e8eeea" /><text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#5b6b62">₹{fmt(t, t % 1 ? 1 : 0)}</text></g>)}
        {groups.map((g, i) => {
          const cx = L + band * (i + 0.5), col = g.color ?? "#16a34a";
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect x={L + band * i} y={T} width={band} height={ih} fill={hover === i ? "rgba(22,163,74,.06)" : "transparent"} />
              {g.n > 0 && g.q1 !== null && (
                <g>
                  <line x1={cx} x2={cx} y1={y(g.whiskerHigh!)} y2={y(g.q3!)} stroke="#334155" strokeWidth={1.4} />
                  <line x1={cx} x2={cx} y1={y(g.q1)} y2={y(g.whiskerLow!)} stroke="#334155" strokeWidth={1.4} />
                  <line x1={cx - bw / 4} x2={cx + bw / 4} y1={y(g.whiskerHigh!)} y2={y(g.whiskerHigh!)} stroke="#334155" strokeWidth={1.4} />
                  <line x1={cx - bw / 4} x2={cx + bw / 4} y1={y(g.whiskerLow!)} y2={y(g.whiskerLow!)} stroke="#334155" strokeWidth={1.4} />
                  <rect x={cx - bw / 2} y={y(g.q3!)} width={bw} height={Math.max(1, y(g.q1) - y(g.q3!))} fill={col} fillOpacity={0.28} stroke={col} strokeWidth={1.6} rx={2} />
                  <line x1={cx - bw / 2} x2={cx + bw / 2} y1={y(g.median!)} y2={y(g.median!)} stroke="#14532d" strokeWidth={3} />
                  {g.outliers.map((o) => <circle key={o.value} cx={cx} cy={y(o.value)} r={2.8} fill="none" stroke="#d97706" strokeWidth={1.3} />)}
                </g>
              )}
              <text x={cx} y={T + ih + 17} textAnchor="middle" fontSize="12" fontWeight="600" fill="#334155">{g.label}</text>
              <text x={cx} y={T + ih + 33} textAnchor="middle" fontSize="11" fill="#5b6b62">n = {int(g.n)}</text>
            </g>
          );
        })}
      </svg>
      {hg && hg.n > 0 && hg.q1 !== null && (
        <div className="tip" style={{ left: Math.min(Math.max(L + band * (hover! + 0.5) + bw / 2 + 8, 0), w - 200), top: 8 }}>
          <b>{hg.label}</b>
          <div>n = {int(hg.n)}</div><div>Median ₹{fmt(hg.median, 2)}</div><div>Q1 ₹{fmt(hg.q1, 2)} · Q3 ₹{fmt(hg.q3, 2)}</div>
          <div>Whiskers ₹{fmt(hg.whiskerLow, 2)} – ₹{fmt(hg.whiskerHigh, 2)}</div><div>Outliers: {int(hg.outlierCount)}</div>{hg.note && <div className="muted">{hg.note}</div>}
        </div>
      )}
      <Caption text={caption} />
    </div>
  );
}
