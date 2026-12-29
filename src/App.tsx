import { useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar,
  XAxis, YAxis, Tooltip, Cell, CartesianGrid,
} from "recharts";

import type {
  DashboardResponse,
  DashboardRow,
  InstitutionDetailResponse,
  Observation,
} from "./lib";

import {
  formatMonth,
  calcLiabilityRatio,
  valueOf,
} from "./lib";

type SortKey = "assets" | "liabilityRatio" | "netIncome" | "npl" | "ldr" | "name";
type ViewTab = "overview" | "risk" | "directory";
type QuickFilter = "ALL" | "LOSS" | "HIGH_DEBT" | "MEGA" | "HIGH_LDR";
type KpiKey = "count" | "assets" | "liabRatio" | "netIncome";

const PAGE_SIZE = 30;
const CACHE_KEY = "nh_dashboard_cache_v1";
const CACHE_TTL_MS = 1000 * 60 * 60;

/* Stillwater design.md Palette */
const SW_INK = "#3B3530";
const SW_INK_SOFT = "#7C7266";
const SW_SAND = "#E3D5C2";
const SW_SAGE = "#9DAF8C";
const SW_SAGE_DEEP = "#6B7A5A";
const SW_TERRA = "#BC6C4E";
const SW_TERRA_DEEP = "#A85B3F";
const SW_DUSK = "#D8A79C";
const COMPARE_COLORS = [SW_SAGE_DEEP, SW_TERRA_DEEP, SW_INK];
const TIER_COLORS = [SW_SAGE_DEEP, SW_SAGE, "#C2CBB6", SW_SAND];

const UNIT_TO_WON = 1;

function toWon(v: number | null | undefined): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  return v * UNIT_TO_WON;
}
function toEok(v: number | null | undefined): number {
  const won = toWon(v);
  return won == null ? 0 : won / 100_000_000;
}
function fmtNumber(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtPercent(v: number | null | undefined, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${fmtNumber(v, digits)}%`;
}
function fmtKrw(v: number | null | undefined): string {
  const won = toWon(v);
  if (won == null) return "—";
  const abs = Math.abs(won);
  const sign = won < 0 ? "-" : "";
  if (abs >= 1_000_000_000_000) return `${sign}${fmtNumber(abs / 1_000_000_000_000, 1)}조`;
  if (abs >= 100_000_000) return `${sign}${fmtNumber(abs / 100_000_000, 0)}억`;
  if (abs >= 1_000_000) return `${sign}${fmtNumber(abs / 1_000_000, 0)}백만`;
  return `${sign}${fmtNumber(abs, 0)}원`;
}
function fmtEokAxis(eok: number): string {
  const abs = Math.abs(eok);
  const sign = eok < 0 ? "-" : "";
  if (abs >= 10_000) return `${sign}${fmtNumber(abs / 10_000, abs >= 100_000 ? 0 : 1)}조`;
  if (abs === 0) return "0";
  return `${sign}${fmtNumber(abs, 0)}억`;
}
function fmtShortAxis(wonRaw: number): string {
  const won = toWon(wonRaw);
  if (won == null) return "0";
  const abs = Math.abs(won);
  const sign = won < 0 ? "-" : "";
  if (abs >= 1_000_000_000_000) return `${sign}${fmtNumber(abs / 1_000_000_000_000, 1)}조`;
  if (abs >= 100_000_000) return `${sign}${fmtNumber(abs / 100_000_000, 0)}억`;
  return `${sign}${fmtNumber(abs, 0)}`;
}
function calcTopPct(values: number[], target: number | null | undefined): number | null {
  if (target == null || !values.length) return null;
  const higher = values.filter((v) => v > target).length;
  return Math.max(1, Math.round(((higher + 1) / values.length) * 100));
}

const VALID_REGIONS = [
  "서울", "경기", "인천", "강원",
  "충북", "충남", "세종", "대전",
  "전북", "전남", "광주",
  "경북", "경남", "대구", "부산", "울산",
  "제주",
];

function normalizeRegion(raw?: string | null): string | null {
  if (!raw || raw.includes("[폐]") || raw.includes("지점")) return null;
  return VALID_REGIONS.find((r) => raw.includes(r)) ?? null;
}

const KOREA_TILES: { code: string; r: number; c: number }[] = [
  { code: "인천", r: 1, c: 1 }, { code: "서울", r: 1, c: 2 },
  { code: "경기", r: 1, c: 3 }, { code: "강원", r: 1, c: 4 },
  { code: "충남", r: 2, c: 1 }, { code: "세종", r: 2, c: 2 },
  { code: "충북", r: 2, c: 3 }, { code: "경북", r: 2, c: 4 },
  { code: "전북", r: 3, c: 1 }, { code: "대전", r: 3, c: 2 },
  { code: "대구", r: 3, c: 3 }, { code: "울산", r: 3, c: 4 },
  { code: "광주", r: 4, c: 1 }, { code: "전남", r: 4, c: 2 },
  { code: "경남", r: 4, c: 3 }, { code: "부산", r: 4, c: 4 },
  { code: "제주", r: 5, c: 2 },
];

const DARK_TOOLTIP_STYLE = {
  background: SW_INK,
  border: "none",
  borderRadius: 6,
  color: "#FAF7F1",
  boxShadow: "0 12px 28px -12px rgba(59, 53, 48, 0.28)",
  fontSize: 12,
};

export default function App() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);

  const [tab, setTab] = useState<ViewTab>("overview");
  const [region, setRegion] = useState("ALL");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("ALL");
  const [q, setQ] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("assets");
  const [page, setPage] = useState(0);

  const [kpiModal, setKpiModal] = useState<KpiKey | null>(null);
  const [compare, setCompare] = useState<Set<string>>(new Set());
  const [showCompare, setShowCompare] = useState(false);

  const [detailCd, setDetailCd] = useState<string | null>(null);
  const [detail, setDetail] = useState<InstitutionDetailResponse | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  async function loadDashboard(force = false) {
    setError(null);
    if (!force) {
      try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { ts: number; data: DashboardResponse };
          if (Date.now() - parsed.ts < CACHE_TTL_MS && parsed.data?.institutions) {
            setData(parsed.data);
            setCachedAt(parsed.ts);
            setLoading(false);
            return;
          }
        }
      } catch {
        // ignore cache parse error
      }
    }
    setLoading(true);
    try {
      const r = await fetch("/api/dashboard");
      const j = (await r.json()) as DashboardResponse;
      if (r.ok && j.institutions) {
        const now = Date.now();
        setData(j);
        setCachedAt(now);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: now, data: j })); } catch {}
      } else {
        setError(JSON.stringify(j));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadDashboard(false); }, []);

  const filtered = useMemo(() => {
    if (!data) return [];
    let rows = data.institutions;
    if (region !== "ALL") rows = rows.filter((r) => normalizeRegion(r.region_name) === region);
    if (quickFilter === "LOSS") rows = rows.filter((r) => (valueOf(r, "SQ005:A") ?? 0) < 0);
    else if (quickFilter === "HIGH_DEBT") rows = rows.filter((r) => (calcLiabilityRatio(r) ?? 0) >= 1500);
    else if (quickFilter === "MEGA") rows = rows.filter((r) => toEok(valueOf(r, "SQ003:A")) >= 10_000);
    else if (quickFilter === "HIGH_LDR") rows = rows.filter((r) => (valueOf(r, "SQ009:C") ?? 0) >= 100);
    if (q.trim()) {
      const n = q.trim();
      rows = rows.filter((r) => r.finance_nm.includes(n) || r.finance_cd.includes(n));
    }
    return [...rows].sort((a, b) => {
      if (sortBy === "name") return a.finance_nm.localeCompare(b.finance_nm, "ko");
      if (sortBy === "assets") return (valueOf(b, "SQ003:A") ?? 0) - (valueOf(a, "SQ003:A") ?? 0);
      if (sortBy === "netIncome") return (valueOf(b, "SQ005:A") ?? 0) - (valueOf(a, "SQ005:A") ?? 0);
      if (sortBy === "npl") return (valueOf(b, "SQ007:C") ?? -1) - (valueOf(a, "SQ007:C") ?? -1);
      if (sortBy === "ldr") return (valueOf(b, "SQ009:C") ?? -1) - (valueOf(a, "SQ009:C") ?? -1);
      return (calcLiabilityRatio(b) ?? 0) - (calcLiabilityRatio(a) ?? 0);
    });
  }, [data, region, quickFilter, q, sortBy]);

  useEffect(() => { setPage(0); }, [region, quickFilter, q, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const paged = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const activeRows = useMemo(() => {
    if (!data) return [];
    return region === "ALL"
      ? data.institutions
      : data.institutions.filter((r) => normalizeRegion(r.region_name) === region);
  }, [data, region]);

  const summary = useMemo(() => {
    if (!data) return null;
    const rows = activeRows;
    const assets = rows.reduce((s, r) => s + (valueOf(r, "SQ003:A") ?? 0), 0);
    const liab = rows.reduce((s, r) => s + (valueOf(r, "SQ004:A4") ?? 0), 0);
    const eq = rows.reduce((s, r) => s + (valueOf(r, "SQ004:AA") ?? 0), 0);
    const ni = rows.reduce((s, r) => s + (valueOf(r, "SQ005:A") ?? 0), 0);
    const roaList = rows.map((r) => valueOf(r, "SQ008:C")).filter((v): v is number => v != null);
    const avgRoa = roaList.length ? roaList.reduce((a, b) => a + b, 0) / roaList.length : null;
    const lossCount = rows.filter((r) => (valueOf(r, "SQ005:A") ?? 0) < 0).length;
    const highLdrCount = rows.filter((r) => (valueOf(r, "SQ009:C") ?? 0) >= 100).length;
    const highDebtCount = rows.filter((r) => (calcLiabilityRatio(r) ?? 0) >= 1500).length;
    const nplList = rows.map((r) => valueOf(r, "SQ007:C")).filter((v): v is number => v != null);
    const avgNpl = nplList.length ? nplList.reduce((a, b) => a + b, 0) / nplList.length : null;
    return { count: rows.length, assets, liab, eq, liabilityRatio: eq ? (liab / eq) * 100 : 0, netIncome: ni, avgRoa, lossCount, highLdrCount, highDebtCount, avgNpl };
  }, [data, activeRows]);

  const regionStats = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, { name: string; count: number; assets: number; liab: number; eq: number; netIncome: number }>();
    for (const row of data.institutions) {
      const name = normalizeRegion(row.region_name);
      if (!name) continue;
      const item = map.get(name) ?? { name, count: 0, assets: 0, liab: 0, eq: 0, netIncome: 0 };
      item.count += 1;
      item.assets += valueOf(row, "SQ003:A") ?? 0;
      item.liab += valueOf(row, "SQ004:A4") ?? 0;
      item.eq += valueOf(row, "SQ004:AA") ?? 0;
      item.netIncome += valueOf(row, "SQ005:A") ?? 0;
      map.set(name, item);
    }
    return [...map.values()].sort((a, b) => b.assets - a.assets);
  }, [data]);

  const regionMap = useMemo(() => {
    const m = new Map<string, (typeof regionStats)[number]>();
    regionStats.forEach((x) => m.set(x.name, x));
    return m;
  }, [regionStats]);

  const tierStats = useMemo(() => {
    const tiers = [
      { label: "초대형 (1조+)", minEok: 10_000, maxEok: Infinity, assets: 0, count: 0 },
      { label: "대형 (5천억+)", minEok: 5_000, maxEok: 10_000, assets: 0, count: 0 },
      { label: "중형 (2천억+)", minEok: 2_000, maxEok: 5_000, assets: 0, count: 0 },
      { label: "소형 (2천억 미만)", minEok: -Infinity, maxEok: 2_000, assets: 0, count: 0 },
    ];
    for (const r of activeRows) {
      const a = valueOf(r, "SQ003:A") ?? 0;
      const aEok = toEok(a);
      const t = tiers.find((x) => aEok >= x.minEok && aEok < x.maxEok) ?? tiers[3];
      t.assets += a;
      t.count += 1;
    }
    return tiers.map((t) => ({ name: t.label.split(" ")[0], fullLabel: t.label, assetsEok: toEok(t.assets), count: t.count }));
  }, [activeRows]);

  const topProfitRows = useMemo(() => {
    return [...activeRows]
      .sort((a, b) => (valueOf(b, "SQ005:A") ?? 0) - (valueOf(a, "SQ005:A") ?? 0))
      .slice(0, 5)
      .map((r) => ({ cd: r.finance_cd, name: r.finance_nm, region: normalizeRegion(r.region_name) ?? "—", ni: valueOf(r, "SQ005:A") ?? 0, assets: valueOf(r, "SQ003:A") ?? 0 }));
  }, [activeRows]);

  const topNplRows = useMemo(() => [...activeRows].filter((r) => valueOf(r, "SQ007:C") != null).sort((a, b) => (valueOf(b, "SQ007:C") ?? 0) - (valueOf(a, "SQ007:C") ?? 0)).slice(0, 8), [activeRows]);
  const topDebtRows = useMemo(() => [...activeRows].filter((r) => calcLiabilityRatio(r) != null).sort((a, b) => (calcLiabilityRatio(b) ?? 0) - (calcLiabilityRatio(a) ?? 0)).slice(0, 8), [activeRows]);
  const worstLossRows = useMemo(() => [...activeRows].filter((r) => (valueOf(r, "SQ005:A") ?? 0) < 0).sort((a, b) => (valueOf(a, "SQ005:A") ?? 0) - (valueOf(b, "SQ005:A") ?? 0)).slice(0, 8), [activeRows]);

  const structureStats = useMemo(() => {
    if (!summary) return [];
    return [{ name: "자산총계", value: toEok(summary.assets) }, { name: "부채총계", value: toEok(summary.liab) }, { name: "자본총계", value: toEok(summary.eq) }];
  }, [summary]);

  const sparkData = useMemo(() => {
    const base = regionStats.slice(0, 12);
    return {
      count: base.map((x) => ({ name: x.name, v: x.count, display: `${fmtNumber(x.count)}개` })),
      assets: base.map((x) => ({ name: x.name, v: toEok(x.assets), display: fmtKrw(x.assets) })),
      liabRatio: base.map((x) => { const r = x.eq ? (x.liab / x.eq) * 100 : 0; return { name: x.name, v: r, display: fmtPercent(r) }; }),
      netIncome: base.map((x) => ({ name: x.name, v: Math.max(toEok(x.netIncome), 0), display: fmtKrw(x.netIncome) })),
    };
  }, [regionStats]);

  function exportCsv() {
    const header = ["코드", "농협명", "권역", "자산총계(원)", "부채총계(원)", "자본총계(원)", "부채비율(%)", "당기순이익(원)", "ROA(%)", "예대율(%)", "고정이하여신비율(%)"];
    const lines = filtered.map((r) => [
      r.finance_cd, r.finance_nm, normalizeRegion(r.region_name) ?? "",
      toWon(valueOf(r, "SQ003:A")) ?? "", toWon(valueOf(r, "SQ004:A4")) ?? "", toWon(valueOf(r, "SQ004:AA")) ?? "",
      calcLiabilityRatio(r)?.toFixed(1) ?? "", toWon(valueOf(r, "SQ005:A")) ?? "",
      valueOf(r, "SQ008:C")?.toFixed(2) ?? "", valueOf(r, "SQ009:C")?.toFixed(1) ?? "", valueOf(r, "SQ007:C")?.toFixed(2) ?? "",
    ].map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","));
    const csv = "\uFEFF" + [header.join(","), ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `nonghyup_${region}_${quickFilter}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  async function openDetail(cd: string) {
    setDetailCd(cd);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/institution?finance_cd=${cd}`);
      const json = await res.json();
      if (!res.ok || !json.institution) {
        setDetailError(json.error ?? `상세 데이터를 불러오지 못했습니다. (HTTP ${res.status})`);
      } else {
        setDetail(json);
      }
    } catch (e) {
      setDetailError(String(e));
    } finally {
      setDetailLoading(false);
    }
  }

  function toggleCompare(cd: string) {
    setCompare((prev) => {
      const next = new Set(prev);
      if (next.has(cd)) next.delete(cd);
      else if (next.size < 3) next.add(cd);
      return next;
    });
  }

  const peerRank = useMemo(() => {
    if (!detail || !data) return null;
    const reg = normalizeRegion(detail.institution.region_name);
    const peers = reg ? data.institutions.filter((r) => normalizeRegion(r.region_name) === reg) : data.institutions;
    const targetRow = data.institutions.find((r) => r.finance_cd === detail.institution.finance_cd);
    if (!targetRow || !peers.length) return null;
    return {
      scope: reg ? `${reg} 권역 (${peers.length}개)` : `전국 (${peers.length}개)`,
      assetTop: calcTopPct(peers.map((r) => valueOf(r, "SQ003:A") ?? 0), valueOf(targetRow, "SQ003:A")),
      niTop: calcTopPct(peers.map((r) => valueOf(r, "SQ005:A") ?? 0), valueOf(targetRow, "SQ005:A")),
      roaTop: calcTopPct(peers.map((r) => valueOf(r, "SQ008:C")).filter((v): v is number => v != null), valueOf(targetRow, "SQ008:C")),
    };
  }, [detail, data]);

  const compareRows = data?.institutions.filter((r) => compare.has(r.finance_cd)) ?? [];
  const maxNi = Math.max(...topProfitRows.map((x) => Math.abs(x.ni)), 1);
  const maxRegNi = Math.max(...regionStats.map((x) => Math.max(x.netIncome, 0)), 1);

  const kpiModalMeta: Record<KpiKey, { title: string; subtitle: string; rows: { name: string; value: number; display: string }[] }> = {
    count: { title: "권역별 조합 수 분포", subtitle: "각 시·도에 속한 지역농협 조합 수", rows: [...regionStats].sort((a, b) => b.count - a.count).map((x) => ({ name: x.name, value: x.count, display: `${fmtNumber(x.count)}개` })) },
    assets: { title: "권역별 총 자산 분포", subtitle: "시·도별 조합 자산총계 합산", rows: [...regionStats].sort((a, b) => b.assets - a.assets).map((x) => ({ name: x.name, value: toEok(x.assets), display: fmtKrw(x.assets) })) },
    liabRatio: { title: "권역별 평균 부채비율", subtitle: "부채총계 ÷ 자본총계 기준", rows: [...regionStats].map((x) => { const r = x.eq ? (x.liab / x.eq) * 100 : 0; return { name: x.name, value: r, display: fmtPercent(r) }; }).sort((a, b) => b.value - a.value) },
    netIncome: { title: "권역별 당기순이익 합계", subtitle: "시·도별 조합 당기순이익 합산", rows: [...regionStats].sort((a, b) => b.netIncome - a.netIncome).map((x) => ({ name: x.name, value: toEok(x.netIncome), display: fmtKrw(x.netIncome) })) },
  };

  return (
    <div className="app">
      <header className="top-bar">
        <div className="top-bar-inner">
          <nav className="nav-tabs" role="tablist">
            <button className={`nav-tab ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>전국 현황</button>
            <button className={`nav-tab ${tab === "risk" ? "active" : ""}`} onClick={() => setTab("risk")}>건전성·리스크</button>
            <button className={`nav-tab ${tab === "directory" ? "active" : ""}`} onClick={() => setTab("directory")}>농협 목록</button>
          </nav>
          <div className="top-actions">
            {region !== "ALL" && <button className="chip-reset" onClick={() => setRegion("ALL")}>{region} ✕</button>}
            <button className="chip-reset" onClick={() => loadDashboard(true)}>새로고침</button>
          </div>
        </div>
      </header>

      <main className="container">
        <div className="hero-title-row fade-up">
          <span className="eyebrow">Regional Cooperative Finance</span>
          <h1>전국 지역농협 금융 대시보드</h1>
          <p className="hero-sub">
            {region === "ALL"
              ? `전국 ${fmtNumber(data?.institutions.length ?? 0)}개 조합의 자산·부채·자본 및 수익성 현황`
              : `${region} 권역 ${fmtNumber(activeRows.length)}개 조합 필터 적용 중`}
          </p>
        </div>

        {error && <div className="error-banner">데이터를 불러오지 못했습니다. {error}</div>}
        {loading && <div className="loading-view"><div className="loader" /><div>데이터를 불러오는 중...</div></div>}

        {data && !loading && (
          <>
            {summary && (
              <section className="kpi-grid-4">
                <SparkKpiCard label="대상 조합 수" value={`${fmtNumber(summary.count)}개`} sub={region === "ALL" ? "전국 합산" : `${region} 권역`} bars={sparkData.count} onClick={() => setKpiModal("count")} />
                <SparkKpiCard label="총 자산" value={fmtKrw(summary.assets)} sub={`부채 ${fmtKrw(summary.liab)}`} bars={sparkData.assets} onClick={() => setKpiModal("assets")} />
                <SparkKpiCard label="평균 부채비율" value={fmtPercent(summary.liabilityRatio)} sub="부채 ÷ 자본" bars={sparkData.liabRatio} onClick={() => setKpiModal("liabRatio")} />
                <SparkKpiCard label="당기순이익 합계" value={fmtKrw(summary.netIncome)} sub={summary.avgRoa != null ? `평균 ROA ${fmtPercent(summary.avgRoa, 2)}` : "최신 기준"} negative={summary.netIncome < 0} bars={sparkData.netIncome} onClick={() => setKpiModal("netIncome")} />
              </section>
            )}

            {tab === "overview" && (
              <div className="bento-stack">
                <section className="bento-row-main">
                  <div className="panel fade-up">
                    <div className="panel-head">
                      <div><h2>권역별 순이익 분포</h2><p>색이 진할수록 순이익 규모가 큽니다 · 클릭 시 필터</p></div>
                      <div className="heat-scale"><span>적자</span><i /><span>최고</span></div>
                    </div>
                    <div className="cartogram-wrap">
                      <div className="cartogram-grid">
                        {KOREA_TILES.map(({ code, r, c }) => {
                          const item = regionMap.get(code);
                          const ni = item?.netIncome ?? 0;
                          const ratio = Math.max(0, Math.min(1, ni / maxRegNi));
                          const isDarkText = ni >= 0 && ratio < 0.5;
                          return (
                            <button
                              key={code}
                              className={`tile-cell ${region === code ? "active" : ""}`}
                              style={{
                                gridRow: r, gridColumn: c,
                                backgroundColor: !item ? "#EDE7DC" : ni < 0 ? "rgba(216, 167, 156, 0.55)" : `rgba(107, 122, 90, ${0.14 + ratio * 0.82})`,
                                color: !item ? SW_INK_SOFT : ni < 0 ? SW_TERRA_DEEP : isDarkText ? SW_INK : "#FAF7F1",
                              }}
                              onClick={() => item && setRegion(region === code ? "ALL" : code)}
                              title={item ? `${code} · 순이익 ${fmtKrw(ni)} · ${item.count}개` : code}
                            >
                              <span className="tile-name">{code}</span>
                              <span className="tile-val">{item ? fmtKrw(ni) : "—"}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="top-regions">
                        <div className="top-regions-title">자산 Top 3 권역</div>
                        {regionStats.slice(0, 3).map((item, i) => (
                          <button key={item.name} className={`top-region-card ${region === item.name ? "active" : ""}`} onClick={() => setRegion(region === item.name ? "ALL" : item.name)}>
                            <span className="tr-rank">{i + 1}</span>
                            <div className="tr-info"><strong>{item.name}</strong><span>{fmtKrw(item.assets)} · {fmtNumber(item.count)}개</span></div>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="panel fade-up">
                    <div className="panel-head"><div><h2>당기순이익 Top 5</h2><p>클릭 시 조합 상세 재무제표</p></div></div>
                    <div className="rank-list">
                      {topProfitRows.map((row, idx) => (
                        <button key={row.cd} className="rank-item" onClick={() => openDetail(row.cd)}>
                          <div className="rank-top">
                            <span className="rank-num">{idx + 1}</span>
                            <span className="rank-name">{row.name}</span>
                            <span className="rank-val">{fmtKrw(row.ni)}</span>
                          </div>
                          <div className="rank-bar-track"><div className="rank-bar-fill" style={{ width: `${(Math.abs(row.ni) / maxNi) * 100}%` }} /></div>
                          <div className="rank-sub">{row.region} · 자산 {fmtKrw(row.assets)}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <section className="bento-row-3">
                  <div className="panel fade-up">
                    <div className="panel-head"><div><h2>규모별 자산 합계</h2><p>초대형·대형·중형·소형 분포</p></div></div>
                    <div className="chart-box">
                      <ResponsiveContainer width="100%" height={224}>
                        <BarChart data={tierStats} margin={{ top: 14, right: 8, left: 4, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} vertical={false} />
                          <XAxis dataKey="name" tick={{ fontSize: 12, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                          <YAxis tickFormatter={(v) => fmtEokAxis(Number(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} width={56} />
                          <Tooltip cursor={{ fill: "rgba(107, 122, 90, 0.08)" }} content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const d = payload[0].payload;
                            return (
                              <div className="chart-tooltip">
                                <div className="chart-tooltip-label">{d.fullLabel}</div>
                                <div className="chart-tooltip-row"><span className="chart-tooltip-name">자산 합계</span><span className="chart-tooltip-value">{fmtEokAxis(d.assetsEok)}</span></div>
                                <div className="chart-tooltip-row"><span className="chart-tooltip-name">조합 수</span><span className="chart-tooltip-value">{fmtNumber(d.count)}개</span></div>
                              </div>
                            );
                          }} />
                          <Bar dataKey="assetsEok" radius={[6, 6, 0, 0]} barSize={36}>
                            {tierStats.map((_, i) => <Cell key={i} fill={TIER_COLORS[i] ?? SW_SAND} />)}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="panel fade-up">
                    <div className="panel-head"><div><h2>자산 · 부채 · 자본 구조</h2><p>선택 범위 합산 재무상태</p></div></div>
                    <div className="chart-box">
                      <ResponsiveContainer width="100%" height={224}>
                        <BarChart data={structureStats} margin={{ top: 14, right: 8, left: 4, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} vertical={false} />
                          <XAxis dataKey="name" tick={{ fontSize: 12, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                          <YAxis tickFormatter={(v) => fmtEokAxis(Number(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} width={56} />
                          <Tooltip cursor={{ fill: "rgba(107, 122, 90, 0.08)" }} formatter={(v: any) => [fmtEokAxis(Number(v)), "금액"]} contentStyle={DARK_TOOLTIP_STYLE} />
                          <Bar dataKey="value" radius={[6, 6, 0, 0]} barSize={44}>
                            <Cell fill={SW_INK} /><Cell fill={SW_TERRA_DEEP} /><Cell fill={SW_SAGE_DEEP} />
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="panel fade-up">
                    <div className="panel-head"><div><h2>권역별 자산 Top 7</h2><p>지역 합산 자산총계 기준</p></div></div>
                    <div className="chart-box">
                      <ResponsiveContainer width="100%" height={224}>
                        <BarChart data={regionStats.slice(0, 7).map((x) => ({ name: x.name, assetsEok: toEok(x.assets) }))} layout="vertical" margin={{ top: 4, right: 16, left: 4, bottom: 4 }}>
                          <XAxis type="number" tickFormatter={(v) => fmtEokAxis(Number(v))} tick={{ fontSize: 10, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                          <YAxis type="category" dataKey="name" width={40} tick={{ fontSize: 12, fill: SW_INK }} axisLine={false} tickLine={false} />
                          <Tooltip cursor={{ fill: "rgba(107, 122, 90, 0.08)" }} formatter={(v: any) => [fmtEokAxis(Number(v)), "자산"]} contentStyle={DARK_TOOLTIP_STYLE} />
                          <Bar dataKey="assetsEok" fill={SW_SAGE_DEEP} radius={[0, 4, 4, 0]} barSize={16} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {tab === "risk" && summary && (
              <div className="bento-stack fade-up">
                <section className="kpi-grid-4">
                  <div className="panel"><div className="spark-label">당기순손실 (적자) 조합</div><div className="spark-value neg">{fmtNumber(summary.lossCount)}개</div><div className="spark-sub">전체의 {fmtPercent((summary.lossCount / Math.max(summary.count, 1)) * 100)}</div></div>
                  <div className="panel"><div className="spark-label">부채비율 1,500%+</div><div className="spark-value" style={{ color: SW_TERRA_DEEP }}>{fmtNumber(summary.highDebtCount)}개</div><div className="spark-sub">고레버리지 주의 조합</div></div>
                  <div className="panel"><div className="spark-label">예대율 100%+ 조합</div><div className="spark-value" style={{ color: SW_TERRA_DEEP }}>{fmtNumber(summary.highLdrCount)}개</div><div className="spark-sub">대출금 ≥ 예수금</div></div>
                  <div className="panel"><div className="spark-label">평균 고정이하여신비율</div><div className="spark-value">{fmtPercent(summary.avgNpl, 2)}</div><div className="spark-sub">NPL 공시 조합 평균</div></div>
                </section>
                <section className="bento-row-3">
                  <div className="panel">
                    <div className="panel-head"><div><h2>적자 규모 Top 8</h2><p>당기순손실 큰 순서</p></div></div>
                    <div className="rank-list">
                      {worstLossRows.map((r, i) => (
                        <button key={r.finance_cd} className="rank-item" onClick={() => openDetail(r.finance_cd)}>
                          <div className="rank-top"><span className="rank-num" style={{ background: SW_DUSK }}>{i + 1}</span><span className="rank-name">{r.finance_nm}</span><span className="rank-val" style={{ color: SW_TERRA_DEEP }}>{fmtKrw(valueOf(r, "SQ005:A"))}</span></div>
                          <div className="rank-sub">{normalizeRegion(r.region_name) ?? "—"} · 자산 {fmtKrw(valueOf(r, "SQ003:A"))}</div>
                        </button>
                      ))}
                      {worstLossRows.length === 0 && <div className="empty">적자 조합이 없습니다.</div>}
                    </div>
                  </div>
                  <div className="panel">
                    <div className="panel-head"><div><h2>부채비율 상위 Top 8</h2><p>부채 ÷ 자본 기준</p></div></div>
                    <div className="rank-list">
                      {topDebtRows.map((r, i) => (
                        <button key={r.finance_cd} className="rank-item" onClick={() => openDetail(r.finance_cd)}>
                          <div className="rank-top"><span className="rank-num" style={{ background: SW_DUSK }}>{i + 1}</span><span className="rank-name">{r.finance_nm}</span><span className="rank-val" style={{ color: SW_TERRA_DEEP }}>{fmtPercent(calcLiabilityRatio(r))}</span></div>
                          <div className="rank-sub">{normalizeRegion(r.region_name) ?? "—"} · 자본 {fmtKrw(valueOf(r, "SQ004:AA"))}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="panel">
                    <div className="panel-head"><div><h2>고정이하여신비율 Top 8</h2><p>여신 건전성 주의</p></div></div>
                    <div className="rank-list">
                      {topNplRows.map((r, i) => (
                        <button key={r.finance_cd} className="rank-item" onClick={() => openDetail(r.finance_cd)}>
                          <div className="rank-top"><span className="rank-num" style={{ background: SW_DUSK }}>{i + 1}</span><span className="rank-name">{r.finance_nm}</span><span className="rank-val" style={{ color: SW_TERRA_DEEP }}>{fmtPercent(valueOf(r, "SQ007:C"), 2)}</span></div>
                          <div className="rank-sub">{normalizeRegion(r.region_name) ?? "—"} · 예대율 {fmtPercent(valueOf(r, "SQ009:C"))}</div>
                        </button>
                      ))}
                      {topNplRows.length === 0 && <div className="empty">NPL 데이터가 없습니다.</div>}
                    </div>
                  </div>
                </section>
              </div>
            )}

            {tab === "directory" && (
              <section className="directory-section fade-up">
                <div className="panel filter-bar-wrap">
                  <div className="filter-bar">
                    <div className="filter-group">
                      <label className="filter-label">지역</label>
                      <select className="select" value={region} onChange={(e) => setRegion(e.target.value)}>
                        <option value="ALL">전체</option>
                        {VALID_REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </div>
                    <div className="filter-group" style={{ flex: 1, minWidth: 200 }}>
                      <label className="filter-label">검색</label>
                      <input className="input" type="search" placeholder="농협 이름 또는 코드" value={q} onChange={(e) => setQ(e.target.value)} />
                    </div>
                    <div className="filter-group">
                      <label className="filter-label">정렬</label>
                      <select className="select" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortKey)}>
                        <option value="assets">자산 규모순</option>
                        <option value="liabilityRatio">부채비율순</option>
                        <option value="netIncome">당기순이익순</option>
                        <option value="npl">고정이하여신비율순</option>
                        <option value="ldr">예대율순</option>
                        <option value="name">이름순</option>
                      </select>
                    </div>
                    <button className="btn btn-secondary" onClick={exportCsv}>CSV 다운로드</button>
                    <div className="filter-count">{fmtNumber(filtered.length)}개</div>
                  </div>
                  <div className="quick-chips">
                    {([["ALL", "전체"], ["LOSS", "적자"], ["HIGH_DEBT", "부채비율 1,500%+"], ["MEGA", "초대형 (1조+)"], ["HIGH_LDR", "예대율 100%+"]] as [QuickFilter, string][]).map(([key, label]) => (
                      <button key={key} className={`quick-chip ${quickFilter === key ? "active" : ""}`} onClick={() => setQuickFilter(key)}>{label}</button>
                    ))}
                  </div>
                </div>

                <div className="panel table-card">
                  <div className="table-scroll">
                    <table className="table">
                      <thead><tr><th style={{ width: 44 }} /><th>농협</th><th>지역</th><th className="num">자산총계</th><th className="num">부채총계</th><th className="num">자본총계</th><th className="num">부채비율</th><th className="num">당기순이익</th><th className="num">NPL</th></tr></thead>
                      <tbody>
                        {paged.map((row) => (
                          <tr key={row.finance_cd} onClick={() => openDetail(row.finance_cd)}>
                            <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={compare.has(row.finance_cd)} onChange={() => toggleCompare(row.finance_cd)} aria-label="비교 선택" /></td>
                            <td><div className="inst-name">{row.finance_nm}</div><div className="inst-code">{row.finance_cd}</div></td>
                            <td>{normalizeRegion(row.region_name) ?? "—"}</td>
                            <td className="num">{fmtKrw(valueOf(row, "SQ003:A"))}</td>
                            <td className="num">{fmtKrw(valueOf(row, "SQ004:A4"))}</td>
                            <td className="num">{fmtKrw(valueOf(row, "SQ004:AA"))}</td>
                            <td className="num">{fmtPercent(calcLiabilityRatio(row))}</td>
                            <td className={`num ${(valueOf(row, "SQ005:A") ?? 0) < 0 ? "neg" : ""}`}>{fmtKrw(valueOf(row, "SQ005:A"))}</td>
                            <td className="num">{fmtPercent(valueOf(row, "SQ007:C"), 2)}</td>
                          </tr>
                        ))}
                        {paged.length === 0 && <tr><td colSpan={9} className="empty-cell">조건에 맞는 농협이 없습니다.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                  {totalPages > 1 && (
                    <div className="pagination">
                      <button className="btn btn-ghost" disabled={safePage === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>이전</button>
                      <span className="page-info">{fmtNumber(safePage + 1)} / {fmtNumber(totalPages)}</span>
                      <button className="btn btn-ghost" disabled={safePage >= totalPages - 1} onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}>다음</button>
                    </div>
                  )}
                </div>
              </section>
            )}

            <footer className="dash-footer">
              <span>지역농협 재무공시 데이터</span>
              <span>{cachedAt ? `캐시 갱신 ${new Date(cachedAt).toLocaleTimeString("ko-KR")}` : ""}</span>
            </footer>
          </>
        )}
      </main>

      {kpiModal && (
        <div className="overlay fade-in" onClick={() => setKpiModal(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <div><div className="sheet-title">{kpiModalMeta[kpiModal].title}</div><div className="sheet-sub">{kpiModalMeta[kpiModal].subtitle}</div></div>
              <button className="icon-btn" onClick={() => setKpiModal(null)}>✕</button>
            </div>
            <div className="chart-wrap" style={{ height: 260, marginBottom: 20 }}>
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={kpiModalMeta[kpiModal].rows} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} width={52} />
                  <Tooltip content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const d = payload[0].payload;
                    return <div className="chart-tooltip"><div className="chart-tooltip-label">{d.name}</div><div className="chart-tooltip-value">{d.display}</div></div>;
                  }} />
                  <Bar dataKey="value" radius={[4, 4, 0, 0]} fill={SW_SAGE_DEEP} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <table className="table">
              <thead><tr><th>권역</th><th className="num">수치</th></tr></thead>
              <tbody>
                {kpiModalMeta[kpiModal].rows.map((r) => (
                  <tr key={r.name} onClick={() => { setRegion(r.name); setKpiModal(null); }}><td>{r.name}</td><td className={`num ${r.value < 0 ? "neg" : ""}`}>{r.display}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {compare.size > 0 && !showCompare && (
        <div className="compare-bar">
          <div className="compare-chips">
            {compareRows.map((r) => <span key={r.finance_cd} className="compare-chip">{r.finance_nm}</span>)}
            {compareRows.length === 1 && <span className="compare-hint">한 개 더 선택하면 비교할 수 있습니다</span>}
          </div>
          <div className="compare-actions">
            <button className="btn btn-secondary" onClick={() => setCompare(new Set())}>초기화</button>
            <button className="btn btn-primary" disabled={compareRows.length < 2} onClick={() => setShowCompare(true)}>비교하기</button>
          </div>
        </div>
      )}

      {detailCd && (
        <div className="overlay fade-in" onClick={() => { setDetailCd(null); setDetail(null); setDetailError(null); }}>
          <div className="sheet slide-left" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <div>
                <div className="sheet-title">{detail?.institution.finance_nm ?? (detailError ? "불러오기 실패" : "불러오는 중...")}</div>
                <div className="sheet-sub">{detail?.institution.region_name ?? ""}{detail?.institution.finance_cd ? ` · ${detail.institution.finance_cd}` : ""}</div>
              </div>
              <button className="icon-btn" onClick={() => { setDetailCd(null); setDetail(null); setDetailError(null); }}>✕</button>
            </div>
            {detailLoading && <div className="detail-loading"><div className="loader" /></div>}
            {detailError && <div className="error-banner">{detailError}</div>}
            {detail && <DetailContent detail={detail} peerRank={peerRank} />}
          </div>
        </div>
      )}

      {showCompare && compareRows.length >= 2 && (
        <div className="overlay fade-in" onClick={() => setShowCompare(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header"><div><div className="sheet-title">농협 비교</div></div><button className="icon-btn" onClick={() => setShowCompare(false)}>✕</button></div>
            <CompareContent rows={compareRows} />
          </div>
        </div>
      )}
    </div>
  );
}

function SparkKpiCard({
  label, value, sub, negative, bars, onClick,
}: {
  label: string; value: string; sub?: string; negative?: boolean;
  bars: { name: string; v: number; display: string }[];
  onClick: () => void;
}) {
  return (
    <button type="button" className="spark-card" onClick={onClick}>
      <div>
        <div className="spark-label">{label}</div>
        <div className={`spark-value ${negative ? "neg" : ""}`}>{value}</div>
        {sub && <div className="spark-sub">{sub}</div>}
      </div>
      <div className="spark-chart" onClick={(e) => e.stopPropagation()}>
        <ResponsiveContainer width="100%" height={44}>
          <BarChart data={bars} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
            <Tooltip cursor={{ fill: "rgba(107, 122, 90, 0.12)" }} content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const d = payload[0].payload;
              return <div className="chart-tooltip"><div className="chart-tooltip-label">{d.name}</div><div className="chart-tooltip-value">{d.display}</div></div>;
            }} />
            <Bar dataKey="v" radius={[2, 2, 0, 0]} fill={SW_SAGE_DEEP} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </button>
  );
}

function DetailContent({
  detail, peerRank,
}: {
  detail: InstitutionDetailResponse;
  peerRank: { scope: string; assetTop: number | null; niTop: number | null; roaTop: number | null } | null;
}) {
  const { observations } = detail;
  const latestByKey = useMemo(() => {
    const map: Record<string, Observation> = {};
    for (const o of observations) {
      if (o.value == null) continue;
      const k = `${o.list_no}:${o.account_cd}`;
      if (!map[k] || map[k].base_month < o.base_month) map[k] = o;
    }
    return map;
  }, [observations]);

  const assets = latestByKey["SQ003:A"]?.value ?? null;
  const liab = latestByKey["SQ004:A4"]?.value ?? null;
  const equity = latestByKey["SQ004:AA"]?.value ?? null;
  const netIncome = latestByKey["SQ005:A"]?.value ?? null;
  const roa = latestByKey["SQ008:C"]?.value ?? null;
  const roe = latestByKey["SQ008:D"]?.value ?? null;
  const ldr = latestByKey["SQ009:C"]?.value ?? null;
  const npl = latestByKey["SQ007:C"]?.value ?? null;
  const liabilityRatio = liab != null && equity ? (liab / equity) * 100 : null;

  const ts = useMemo(() => {
    const byMonth: Record<string, any> = {};
    for (const o of observations) {
      if (o.value == null) continue;
      const k = `${o.list_no}:${o.account_cd}`;
      if (!["SQ003:A", "SQ004:A4", "SQ004:AA", "SQ005:A"].includes(k)) continue;
      const b = (byMonth[o.base_month] ||= { month: o.base_month });
      if (k === "SQ003:A") b.assets = o.value;
      if (k === "SQ004:A4") b.liab = o.value;
      if (k === "SQ004:AA") b.equity = o.value;
      if (k === "SQ005:A") b.netIncome = o.value;
    }
    return Object.values(byMonth).sort((a: any, b: any) => a.month.localeCompare(b.month));
  }, [observations]);

  return (
    <div className="detail-body">
      {peerRank && (
        <div className="peer-banner">
          <div className="peer-title">{peerRank.scope} 상대평가</div>
          <div className="peer-chips">
            {peerRank.assetTop != null && <span className="peer-chip">자산 <strong>상위 {peerRank.assetTop}%</strong></span>}
            {peerRank.niTop != null && <span className="peer-chip">순이익 <strong>상위 {peerRank.niTop}%</strong></span>}
            {peerRank.roaTop != null && <span className="peer-chip">ROA <strong>상위 {peerRank.roaTop}%</strong></span>}
          </div>
        </div>
      )}
      <div className="detail-kpis">
        <KPI label="자산총계" value={fmtKrw(assets)} />
        <KPI label="부채총계" value={fmtKrw(liab)} />
        <KPI label="자본총계" value={fmtKrw(equity)} />
        <KPI label="부채비율" value={fmtPercent(liabilityRatio)} />
        <KPI label="당기순이익" value={fmtKrw(netIncome)} negative={(netIncome ?? 0) < 0} />
      </div>
      {ts.length > 0 ? (
        <>
          <div className="detail-section">
            <div className="section-title">자산 · 부채 · 자본 추이</div>
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height={240}>
                <LineChart data={ts} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} vertical={false} />
                  <XAxis dataKey="month" tickFormatter={(v) => formatMonth(String(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={(v) => fmtShortAxis(Number(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip content={<ChartTooltip />} />
                  <Line type="monotone" dataKey="assets" name="자산" stroke={SW_INK} strokeWidth={2.5} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="liab" name="부채" stroke={SW_TERRA_DEEP} strokeWidth={2} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="equity" name="자본" stroke={SW_SAGE_DEEP} strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div className="detail-section">
            <div className="section-title">당기순이익 추이</div>
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={ts} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} vertical={false} />
                  <XAxis dataKey="month" tickFormatter={(v) => formatMonth(String(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={(v) => fmtShortAxis(Number(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="netIncome" name="당기순이익" fill={SW_SAGE_DEEP} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      ) : (
        <div className="empty">시계열 데이터가 없습니다.</div>
      )}
      {(roa != null || roe != null || ldr != null || npl != null) && (
        <div className="detail-section">
          <div className="section-title">주요 지표</div>
          <div className="detail-kpis">
            {roa != null && <KPI label="ROA" value={fmtPercent(roa, 2)} />}
            {roe != null && <KPI label="ROE" value={fmtPercent(roe, 2)} />}
            {ldr != null && <KPI label="예대율" value={fmtPercent(ldr)} />}
            {npl != null && <KPI label="고정이하여신비율" value={fmtPercent(npl, 2)} />}
          </div>
        </div>
      )}
    </div>
  );
}

function CompareContent({ rows }: { rows: DashboardRow[] }) {
  const metrics = [
    { key: "SQ003:A", label: "자산총계", fmt: fmtKrw },
    { key: "SQ004:A4", label: "부채총계", fmt: fmtKrw },
    { key: "SQ004:AA", label: "자본총계", fmt: fmtKrw },
    { key: "SQ005:A", label: "당기순이익", fmt: fmtKrw },
    { key: "SQ008:C", label: "ROA", fmt: (v: any) => fmtPercent(v, 2) },
    { key: "SQ008:D", label: "ROE", fmt: (v: any) => fmtPercent(v, 2) },
    { key: "SQ009:C", label: "예대율", fmt: (v: any) => fmtPercent(v) },
  ];
  return (
    <div className="detail-body">
      <div className="compare-legend">
        {rows.map((r, i) => <span key={r.finance_cd} className="legend-item"><span className="legend-dot" style={{ background: COMPARE_COLORS[i] }} />{r.finance_nm}</span>)}
      </div>
      {metrics.map((m) => {
        const values = rows.map((r) => valueOf(r, m.key) ?? 0);
        const max = Math.max(...values.map(Math.abs), 1);
        return (
          <div key={m.key} className="compare-row">
            <div className="compare-label">{m.label}</div>
            <div className="compare-bars">
              {rows.map((r, i) => {
                const v = valueOf(r, m.key);
                const pct = v == null ? 0 : (Math.abs(v) / max) * 100;
                return (
                  <div key={r.finance_cd} className="compare-bar-line">
                    <div className="compare-bar-track"><div className="compare-bar-fill" style={{ width: `${pct}%`, background: COMPARE_COLORS[i] }} /></div>
                    <span className="compare-value">{m.fmt(v)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function KPI({ label, value, negative }: { label: string; value: string; negative?: boolean }) {
  return <div className="kpi"><div className="kpi-label">{label}</div><div className={`kpi-value ${negative ? "neg" : ""}`}>{value}</div></div>;
}

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload || !payload.length) return null;
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-label">{formatMonth(String(label))}</div>
      {payload.map((p: any) => (
        <div key={p.name} className="chart-tooltip-row">
          <span className="chart-tooltip-dot" style={{ background: p.color }} />
          <span className="chart-tooltip-name">{p.name}</span>
          <span className="chart-tooltip-value">{fmtKrw(p.value)}</span>
        </div>
      ))}
    </div>
  );
}
