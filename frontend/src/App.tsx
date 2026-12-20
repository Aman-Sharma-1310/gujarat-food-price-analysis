import { useEffect, useState } from "react";
import Overview from "./pages/Overview";
import Commodity from "./pages/Commodity";
import Trends from "./pages/Trends";
import Statistics from "./pages/Statistics";
import StatisticalTests from "./pages/StatisticalTests";
import { useCoverage } from "./api";

const PAGES = [
  { id: "overview", label: "Overview", icon: "▦", el: Overview },
  { id: "commodity", label: "Commodity Analysis", icon: "◍", el: Commodity },
  { id: "trends", label: "Price Trends", icon: "↗", el: Trends },
  { id: "statistics", label: "Statistical Analysis", icon: "Σ", el: Statistics },
  { id: "tests", label: "Statistical Tests", icon: "χ", el: StatisticalTests },
] as const;

const fromHash = () => PAGES.find((p) => p.id === window.location.hash.slice(1))?.id ?? "overview";

export default function App() {
  const [page, setPage] = useState<string>(fromHash());
  useEffect(() => { const h = () => setPage(fromHash()); window.addEventListener("hashchange", h); return () => window.removeEventListener("hashchange", h); }, []);
  const Current = PAGES.find((p) => p.id === page)!.el;
  const cov = useCoverage();
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><div className="brand-logo">₹</div><div><div className="brand-title">Gujarat Food<br />Price Analysis</div></div></div>
        <nav className="nav" aria-label="Main navigation">
          {PAGES.map((p) => (
            <button key={p.id} className={p.id === page ? "active" : ""} aria-current={p.id === page ? "page" : undefined} onClick={() => { window.location.hash = p.id; setPage(p.id); window.scrollTo(0, 0); }}>
              <span className="ico" aria-hidden>{p.icon}</span>{p.label}
            </button>
          ))}
        </nav>
        <div className="side-note"><b>Gujarat, India</b> — State-level coverage.<br />{cov ? cov.statement : "Historical retail and wholesale food-price analysis, Gujarat, India."}<br />Not live; no district-level data.</div>
      </aside>
      <main className="main"><Current key={page} /></main>
    </div>
  );
}
