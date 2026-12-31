import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "./components/ui/button";
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar,
  ScatterChart, Scatter, ZAxis, ReferenceLine,
  RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar,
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
type ViewTab = "overview" | "analytics" | "risk" | "benchmark" | "merger" | "directory" | "ranking";
type QuickFilter = "ALL" | "LOSS" | "HIGH_DEBT" | "MEGA" | "HIGH_LDR";
type KpiKey = "count" | "assets" | "liabRatio" | "netIncome";
type CompareTab = "compare" | "merger";
type HistMetric = "roa" | "ldr" | "npl";

const PAGE_SIZE = 30;
const CACHE_KEY = "nh_dashboard_cache_v1";
const CACHE_TTL_MS = 1000 * 60 * 60;

/* Stillwater design.md Palette */
const SW_INK = "#172B4D";
const SW_INK_SOFT = "#718096";
const SW_SAND = "#E7EDF5";
const SW_SAGE = "#8BC7A5";
const SW_SAGE_DEEP = "#087F5B";
const SW_TERRA = "#FF7A59";
const SW_TERRA_DEEP = "#E55353";
const SW_DUSK = "#FFF1EF";
const COMPARE_COLORS = ["#087F5B", "#36A879", "#A3C96C"];
const TIER_COLORS = ["#087F5B", "#36A879", "#8FC56D", "#B8CDBF"];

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
function calcScore(values: number[], target: number | null | undefined, invert = false): number {
  if (target == null || !values.length) return 50;
  const below = values.filter((v) => v < target).length;
  const pct = Math.round((below / values.length) * 100);
  return Math.max(5, Math.min(100, invert ? 100 - pct : pct));
}
function percentileScore(values: number[], target: number | null, lowerIsBetter = false): number | null {
  if (target == null || !Number.isFinite(target) || !values.length) return null;
  return Math.round((values.filter((v) => lowerIsBetter ? v > target : v < target).length / values.length) * 100);
}

function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 3) return null;
  const mx = xs.reduce((a,b)=>a+b,0)/xs.length;
  const my = ys.reduce((a,b)=>a+b,0)/ys.length;
  const numerator = xs.reduce((s,x,i)=>s+(x-mx)*(ys[i]-my),0);
  const dx = xs.reduce((s,x)=>s+(x-mx)**2,0);
  const dy = ys.reduce((s,y)=>s+(y-my)**2,0);
  return dx > 0 && dy > 0 ? numerator / Math.sqrt(dx*dy) : null;
}
function linearRegression(xs: number[], ys: number[]) {
  if (xs.length !== ys.length || xs.length < 3) return null;
  const mx=xs.reduce((a,b)=>a+b,0)/xs.length, my=ys.reduce((a,b)=>a+b,0)/ys.length;
  const variance=xs.reduce((s,x)=>s+(x-mx)**2,0);
  if (variance===0) return null;
  const slope=xs.reduce((s,x,i)=>s+(x-mx)*(ys[i]-my),0)/variance;
  const intercept=my-slope*mx;
  const predicted=xs.map(x=>intercept+slope*x);
  const ssRes=ys.reduce((s,y,i)=>s+(y-predicted[i])**2,0);
  const ssTot=ys.reduce((s,y)=>s+(y-my)**2,0);
  return {slope,intercept,r2:ssTot>0?1-ssRes/ssTot:null};
}

function assetTier(value: number): string {
  if (value >= 10000) return "초대형";
  if (value >= 5000) return "대형";
  if (value >= 2000) return "중형";
  return "소형";
}

const VALID_REGIONS = [
  "서울", "경기", "인천", "강원",
  "충북", "충남", "세종", "대전",
  "전북", "전남", "광주",
  "경북", "경남", "대구", "부산", "울산",
  "제주",
];

function normalizeRegion(raw?: string | null, cityRaw?: string | null): string | null {
  if ((raw ?? "").includes("[폐]") || (raw ?? "").includes("지점")) return null;
  const city = (cityRaw ?? "").replace(/\s/g, "");
  // 세종시 편입 전 연기군·조치원읍 표기도 세종으로 통일
  if (/세종|조치원|연기/.test(city) || /세종/.test(raw ?? "")) return "세종";
  if (!raw) return null;
  return VALID_REGIONS.find((r) => raw.includes(r)) ?? null;
}

function addressRegion(address?: string | null): string | null {
  const a = (address ?? "").trim();
  const prefixes: Array<[RegExp, string]> = [
    [/^서울특별시/, "서울"], [/^부산광역시/, "부산"], [/^대구광역시/, "대구"],
    [/^인천광역시/, "인천"], [/^광주광역시/, "광주"], [/^대전광역시/, "대전"],
    [/^울산광역시/, "울산"], [/^세종특별자치시/, "세종"], [/^경기도/, "경기"],
    [/^강원(?:특별자치도|도)/, "강원"], [/^충청북도/, "충북"], [/^충청남도/, "충남"],
    [/^전북(?:특별자치도|도)/, "전북"], [/^전라남도/, "전남"], [/^경상북도/, "경북"],
    [/^경상남도/, "경남"], [/^제주(?:특별자치도|도)/, "제주"],
  ];
  return prefixes.find(([pattern]) => pattern.test(a))?.[1] ?? null;
}

function addressLocality(address?: string | null): string {
  const parts = (address ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  if (parts[0].includes("세종")) return "세종";
  return parts.slice(1).find((part) => /(?:시|군|구)$/.test(part)) ?? parts[0];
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
  background: "#172B4D",
  border: "none",
  borderRadius: 6,
  color: "#FFFFFF",
  boxShadow: "0 1px 4px rgba(0, 0, 0, 0.06)",
  fontSize: 12,
};

const DARK_TOOLTIP_ITEM = { color: "#FFFFFF" };
const DARK_TOOLTIP_LABEL = { color: "#B9C9E0", fontWeight: 600, marginBottom: 4 };

export default function App() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [regionalContext, setRegionalContext] = useState<Array<{year:number;adm_cd:string;adm_nm:string;metric_key:string;metric_value:number;unit:string}>>([]);
  const [regionalContextError, setRegionalContextError] = useState<string | null>(null);

  const [tab, setTab] = useState<ViewTab>("overview");
  const [region, setRegion] = useState("ALL");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("ALL");
  const [q, setQ] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("assets");
  const [page, setPage] = useState(0);
  const [directoryRegion, setDirectoryRegion] = useState("ALL");
  const [directoryCity, setDirectoryCity] = useState("");
  const [rankingMetric, setRankingMetric] = useState<"assets" | "netIncome" | "roa" | "roe" | "npl">("assets");

  const [kpiModal, setKpiModal] = useState<KpiKey | null>(null);
  const [compare, setCompare] = useState<Set<string>>(new Set());
  const [showCompare, setShowCompare] = useState(false);
  const [compareTab, setCompareTab] = useState<CompareTab>("compare");
  const [mergerLeft, setMergerLeft] = useState("");
  const [mergerRight, setMergerRight] = useState("");
  const [manualMergerPairs, setManualMergerPairs] = useState<[string, string][]>(() => { try { const saved = localStorage.getItem("coop_insight_manual_merger_pairs"); return saved ? JSON.parse(saved) as [string, string][] : []; } catch { return []; } });

  const [detailCd, setDetailCd] = useState<string | null>(null);
  const [detail, setDetail] = useState<InstitutionDetailResponse | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [scatterMode, setScatterMode] = useState<"ALL" | "RISK" | "PROFIT" | "MEGA">("ALL");
  const [scatterLimit, setScatterLimit] = useState<60 | 150 | 350>(150);
  const [scatterAppliedQuery, setScatterAppliedQuery] = useState("");
  const scatterSearchTimer = useRef<number | null>(null);
  const [analyticsRegion, setAnalyticsRegion] = useState("ALL");
  const [analyticsCity, setAnalyticsCity] = useState("ALL");
  const [analyticsInstitutionCd, setAnalyticsInstitutionCd] = useState("");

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
          }
        }
      } catch {}
    }
    setLoading(true);
    try {
      const [dashboardResponse, directoryResponse] = await Promise.all([
        fetch("/api/dashboard", { cache: "no-store" }),
        fetch("/api/db?kind=institutions&limit=10000", { cache: "no-store" }),
      ]);
      const j = (await dashboardResponse.json()) as DashboardResponse;
      const directoryJson = directoryResponse.ok ? await directoryResponse.json() : { data: [] };
      const directory = new Map<string, { address?: string; region_name?: string; city_name?: string }>(
        (directoryJson.data ?? []).map((row: any) => [row.finance_cd, row] as [string, { address?: string; region_name?: string; city_name?: string }])
      );
      if (dashboardResponse.ok && j.institutions) {
        const enriched: DashboardResponse = {
          ...j,
          institutions: j.institutions.map((row) => {
            const meta = directory.get(row.finance_cd);
            const address = meta?.address ?? "";
            const region_name = addressRegion(address) ?? row.region_name ?? meta?.region_name ?? "";
            const city_name = addressLocality(address) || row.city_name || meta?.city_name || "";
            return { ...row, address, region_name, city_name };
          }),
        };
        const now = Date.now();
        setData(enriched);
        setCachedAt(now);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: now, data: enriched })); } catch {}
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
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({kind:"regionalIndicators",source:"SGIS_CENSUS",limit:"6000"});
    fetch("/api/db?"+params.toString(),{cache:"default"})
      .then(async (response) => {
        if (!response.ok) throw new Error("지역 통계 조회 실패: "+response.status);
        const json = await response.json();
        return (json.data ?? []) as Array<{year:number;adm_cd:string;adm_nm:string;metric_key:string;metric_value:number;unit:string}>;
      })
      .then((rows) => { if (!cancelled) setRegionalContext(rows); })
      .catch((e) => { if (!cancelled) setRegionalContextError(String(e)); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => { try { localStorage.setItem("coop_insight_manual_merger_pairs", JSON.stringify(manualMergerPairs)); } catch {} }, [manualMergerPairs]);


  const filtered = useMemo(() => {
    if (!data) return [];
    let rows = data.institutions;
    if (region !== "ALL") rows = rows.filter((r) => normalizeRegion(r.region_name, r.city_name) === region);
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

  const directoryRegions = useMemo(() => {
    if (!data) return [];
    return VALID_REGIONS.map((name) => ({
      name,
      count: data.institutions.filter((r) => (normalizeRegion(r.region_name, r.city_name) ?? addressRegion(r.address)) === name).length,
    })).filter((item) => item.count > 0);
  }, [data]);

  const directoryCities = useMemo(() => {
    if (!data || !directoryRegion) return [];
    const counts = new Map<string, number>();
    data.institutions.forEach((r) => {
      if ((normalizeRegion(r.region_name, r.city_name) ?? addressRegion(r.address)) !== directoryRegion) return;
      const city = (r.city_name || addressLocality(r.address) || "").trim();
      if (city) counts.set(city, (counts.get(city) ?? 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], "ko")).map(([name, count]) => ({ name, count }));
  }, [data, directoryRegion]);

  const selectedRegionRows = useMemo(() => {
    if (!data || directoryRegion === "ALL") return [];
    return data.institutions.filter((r) => (normalizeRegion(r.region_name, r.city_name) ?? addressRegion(r.address)) === directoryRegion);
  }, [data, directoryRegion]);

  const selectedRegionSummary = useMemo(() => {
    const assets = selectedRegionRows.reduce((sum, r) => sum + (valueOf(r, "SQ003:A") ?? 0), 0);
    const netIncome = selectedRegionRows.reduce((sum, r) => sum + (valueOf(r, "SQ005:A") ?? 0), 0);
    const roaValues = selectedRegionRows.map((r) => valueOf(r, "SQ008:C")).filter((v): v is number => v != null && Number.isFinite(v));
    const avgRoa = roaValues.length ? roaValues.reduce((sum, v) => sum + v, 0) / roaValues.length : null;
    const top = [...selectedRegionRows].sort((a,b) => (valueOf(b, "SQ003:A") ?? 0) - (valueOf(a, "SQ003:A") ?? 0)).slice(0,3);
    return { assets, netIncome, avgRoa, top };
  }, [selectedRegionRows]);

  const directoryFiltered = useMemo(() => {
    if (!data) return [];
    return data.institutions.filter((r) => {
      if (directoryRegion !== "ALL" && (normalizeRegion(r.region_name, r.city_name) ?? addressRegion(r.address)) !== directoryRegion) return false;
      const city = (r.city_name || addressLocality(r.address) || "").trim();
      if (directoryCity && city !== directoryCity) return false;
      if (q.trim() && !r.finance_nm.includes(q.trim()) && !r.finance_cd.includes(q.trim())) return false;
      if (quickFilter === "LOSS" && (valueOf(r, "SQ005:A") ?? 0) >= 0) return false;
      if (quickFilter === "HIGH_DEBT" && (calcLiabilityRatio(r) ?? 0) < 1500) return false;
      if (quickFilter === "MEGA" && toEok(valueOf(r, "SQ003:A")) < 10_000) return false;
      if (quickFilter === "HIGH_LDR" && (valueOf(r, "SQ009:C") ?? 0) < 100) return false;
      return true;
    }).sort((a, b) => {
      if (sortBy === "name") return a.finance_nm.localeCompare(b.finance_nm, "ko");
      if (sortBy === "assets") return (valueOf(b, "SQ003:A") ?? 0) - (valueOf(a, "SQ003:A") ?? 0);
      if (sortBy === "netIncome") return (valueOf(b, "SQ005:A") ?? 0) - (valueOf(a, "SQ005:A") ?? 0);
      if (sortBy === "npl") return (valueOf(b, "SQ007:C") ?? -1) - (valueOf(a, "SQ007:C") ?? -1);
      if (sortBy === "ldr") return (valueOf(b, "SQ009:C") ?? -1) - (valueOf(a, "SQ009:C") ?? -1);
      return (calcLiabilityRatio(b) ?? 0) - (calcLiabilityRatio(a) ?? 0);
    });
  }, [data, directoryRegion, directoryCity, q, quickFilter, sortBy]);

  const directoryTotalPages = Math.max(1, Math.ceil(directoryFiltered.length / PAGE_SIZE));
  const directorySafePage = Math.min(page, directoryTotalPages - 1);
  const directoryPaged = directoryFiltered.slice(directorySafePage * PAGE_SIZE, (directorySafePage + 1) * PAGE_SIZE);

  const rankingRows = useMemo(() => {
    if (!data) return [];
    const metricValue = (r: DashboardRow): number | null => {
      if (rankingMetric === "assets") return valueOf(r, "SQ003:A");
      if (rankingMetric === "netIncome") return valueOf(r, "SQ005:A");
      if (rankingMetric === "roa") return valueOf(r, "SQ008:C");
      if (rankingMetric === "roe") return valueOf(r, "SQ008:D");
      return valueOf(r, "SQ007:C");
    };
    return data.institutions
      .map((row) => ({ row, value: metricValue(row) }))
      .filter((item): item is { row: DashboardRow; value: number } => item.value != null && Number.isFinite(item.value))
      .sort((a,b) => rankingMetric === "npl" ? a.value - b.value : b.value - a.value)
      .slice(0, 100);
  }, [data, rankingMetric]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const paged = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const activeRows = useMemo(() => {
    if (!data) return [];
    return region === "ALL"
      ? data.institutions
      : data.institutions.filter((r) => normalizeRegion(r.region_name, r.city_name) === region);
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
    const equityMultiplier = eq > 0 ? assets / eq : 0;
    const impliedRoe = eq > 0 ? (ni / eq) * 100 : 0;
    const impliedRoa = assets > 0 ? (ni / assets) * 100 : 0;
    return {
      count: rows.length, assets, liab, eq,
      liabilityRatio: eq ? (liab / eq) * 100 : 0,
      netIncome: ni, avgRoa, lossCount, highLdrCount, highDebtCount, avgNpl,
      equityMultiplier, impliedRoe, impliedRoa,
    };
  }, [data, activeRows]);

  /* ── 재무 분석 탭용 산점도 데이터 ── */
  const analyticsPoints = useMemo(() => {
    return activeRows.map((r) => {
      const assets = valueOf(r, "SQ003:A") ?? 0;
      const eq = valueOf(r, "SQ004:AA") ?? 0;
      const ni = valueOf(r, "SQ005:A") ?? 0;
      const roa = valueOf(r, "SQ008:C") ?? (assets > 0 ? (ni / assets) * 100 : null);
      const npl = valueOf(r, "SQ007:C");
      const debtRatio = calcLiabilityRatio(r);
      const mult = eq > 0 ? assets / eq : null;
      return {
        cd: r.finance_cd,
        name: r.finance_nm,
        region: normalizeRegion(r.region_name, r.city_name) ?? "—",
        assetsEok: toEok(assets),
        eqEok: Math.max(toEok(eq), 1),
        niEok: toEok(ni),
        netIncome: valueOf(r, "SQ005:A"),
        liabilities: valueOf(r, "SQ004:A4"),
        equity: valueOf(r, "SQ004:AA"),
        roa,
        roe: valueOf(r, "SQ008:D"),
        npl,
        debtRatio,
        ldr: valueOf(r, "SQ009:C"),
        city: r.city_name || "",
        mult,
      };
    });
  }, [activeRows]);

  const analyticsCities = useMemo(() => {
    const cities = analyticsPoints.filter((p) => analyticsRegion === "ALL" || p.region === analyticsRegion).map((p) => p.city.trim()).filter(Boolean);
    return [...new Set(cities)].sort((a,b)=>a.localeCompare(b,"ko"));
  }, [analyticsPoints, analyticsRegion]);

  const analyticsInstitutions = useMemo(() => analyticsPoints.filter((p) =>
    (analyticsRegion === "ALL" || p.region === analyticsRegion) && (analyticsCity === "ALL" || p.city.trim() === analyticsCity)
  ), [analyticsPoints, analyticsRegion, analyticsCity]);

  const selectedAnalyticsInstitution = useMemo(() => analyticsPoints.find((p) => p.cd === analyticsInstitutionCd) ?? null, [analyticsPoints, analyticsInstitutionCd]);

  const matchedAnalyticsInstitutions = useMemo(() => {
    const query = scatterAppliedQuery.toLocaleLowerCase().replace(/\\s+/g,"");
    if (!query) return [];
    return analyticsPoints.filter((p) => [p.name,p.city,p.region,p.cd].some((v)=>String(v ?? "").toLocaleLowerCase().replace(/\\s+/g,"").includes(query))).slice(0,30);
  }, [analyticsPoints, scatterAppliedQuery]);

  // 권역·시군·농협 선택은 검색/강조용이며, 개별 농협 선택으로 산점도 모집단을 바꾸지 않는다.
  const filteredAnalytics = useMemo(() => {
    let rows = analyticsPoints;
    if (scatterMode === "RISK") rows = rows.filter((p) => (p.roa ?? 0) < 0 || (p.npl ?? 0) >= 3 || (p.ldr ?? 0) >= 100 || (p.netIncome ?? 0) < 0);
    else if (scatterMode === "PROFIT") rows = rows.filter((p) => (p.roa ?? 0) >= 0.5);
    else if (scatterMode === "MEGA") rows = rows.filter((p) => p.assetsEok >= 10_000);
    return rows;
  }, [analyticsPoints, scatterMode]);

  const scatterKeyword = scatterAppliedQuery.toLocaleLowerCase().replace(/\\s+/g,"");
  const isScatterMatch = (p: typeof analyticsPoints[number]) => Boolean(scatterKeyword) && [p.name,p.city,p.region,p.cd].some((v)=>String(v ?? "").toLocaleLowerCase().replace(/\\s+/g,"").includes(scatterKeyword));
  const dupontScatter = useMemo(() => filteredAnalytics.filter((p) => p.mult != null && p.mult > 0 && p.mult < 35 && p.roa != null && p.roa > -10 && p.roa < 10).slice(0, scatterLimit), [filteredAnalytics, scatterLimit]);
  const sizeProfitScatter = useMemo(() => filteredAnalytics.filter((p) => p.assetsEok >= 100 && p.roa != null && p.roa > -10 && p.roa < 10).slice(0, scatterLimit), [filteredAnalytics, scatterLimit]);
  const riskMatrixScatter = useMemo(() => filteredAnalytics.filter((p) => p.ldr != null && p.ldr > 0 && p.ldr < 250 && p.npl != null && p.npl >= 0 && p.npl < 25).slice(0, scatterLimit), [filteredAnalytics, scatterLimit]);

  const regionStats = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, { name: string; count: number; assets: number; liab: number; eq: number; netIncome: number }>();
    for (const row of data.institutions) {
      const name = normalizeRegion(row.region_name, row.city_name);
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

  const regionalSummary = useMemo(() => {
    const regionByCode: Record<string,string> = {
      "11":"서울","21":"부산","22":"대구","23":"인천","24":"광주","25":"대전","26":"울산","29":"세종",
      "31":"경기","32":"강원","33":"충북","34":"충남","35":"전북","36":"전남","37":"경북","38":"경남","39":"제주",
    };
    const grouped = new Map<string,{region:string;year:number;population:number;farmHouseholds:number;farmPopulation:number;agingSum:number;agingCount:number;ageSum:number;ageCount:number;dependencySum:number;dependencyCount:number}>();
    for (const row of regionalContext) {
      const code=String(row.adm_cd).slice(0,2), regionName=regionByCode[code];
      if(!regionName) continue;
      const key=regionName+"|"+row.year;
      const item=grouped.get(key)??{region:regionName,year:row.year,population:0,farmHouseholds:0,farmPopulation:0,agingSum:0,agingCount:0,ageSum:0,ageCount:0,dependencySum:0,dependencyCount:0};
      if(row.metric_key==="total_population") item.population+=row.metric_value||0;
      if(row.metric_key==="farm_households") item.farmHouseholds+=row.metric_value||0;
      if(row.metric_key==="farm_population") item.farmPopulation+=row.metric_value||0;
      if(row.metric_key==="aging_index"){item.agingSum+=row.metric_value||0;item.agingCount++;}
      if(row.metric_key==="average_age"){item.ageSum+=row.metric_value||0;item.ageCount++;}
      if(row.metric_key==="old_age_dependency"){item.dependencySum+=row.metric_value||0;item.dependencyCount++;}
      grouped.set(key,item);
    }
    return [...grouped.values()].map(x=>({...x,agingIndex:x.agingCount?x.agingSum/x.agingCount:null,averageAge:x.ageCount?x.ageSum/x.ageCount:null,oldAgeDependency:x.dependencyCount?x.dependencySum/x.dependencyCount:null})).sort((a,b)=>a.region.localeCompare(b.region,"ko")||a.year-b.year);
  },[regionalContext]);

  const regionalChange = useMemo(() => {
    return VALID_REGIONS.map((name)=>{
      const old=regionalSummary.find(x=>x.region===name&&x.year===2020);
      const latest=regionalSummary.find(x=>x.region===name&&x.year===2025);
      const populationChange=old&&latest&&old.population>0?(latest.population/old.population-1)*100:null;
      const farmChange=old&&latest&&old.farmHouseholds>0?(latest.farmHouseholds/old.farmHouseholds-1)*100:null;
      return {name,old,latest,populationChange,farmChange};
    }).filter(x=>x.latest||x.old).sort((a,b)=>(a.populationChange??0)-(b.populationChange??0));
  },[regionalSummary]);

  const regionalModelRows = useMemo(() => {
    return regionalChange.flatMap((item) => {
      if (!item.old || !item.latest || item.old.population <= 0 || item.old.farmHouseholds <= 0) return [];
      const financial = analyticsPoints.filter((p) => p.region === item.name);
      const npl = financial.map((p) => p.npl).filter((v): v is number => v != null && Number.isFinite(v));
      const roa = financial.map((p) => p.roa).filter((v): v is number => v != null && Number.isFinite(v));
      const populationCagr = (Math.pow(item.latest.population / item.old.population, 1 / 5) - 1) * 100;
      const farmCagr = (Math.pow(item.latest.farmHouseholds / item.old.farmHouseholds, 1 / 5) - 1) * 100;
      return [{
        name: item.name,
        populationChange: item.populationChange ?? 0,
        farmChange: item.farmChange ?? 0,
        population2030: Math.max(0, item.latest.population * Math.pow(1 + populationCagr / 100, 5)),
        farmHouseholds2030: Math.max(0, item.latest.farmHouseholds * Math.pow(1 + farmCagr / 100, 5)),
        avgNpl: npl.length ? npl.reduce((a,b)=>a+b,0)/npl.length : null,
        avgRoa: roa.length ? roa.reduce((a,b)=>a+b,0)/roa.length : null,
        institutionCount: financial.length,
      }];
    });
  }, [regionalChange, analyticsPoints]);

  const financialCorrelationRows = useMemo(() => {
    const pairs = [
      {label:"ROA × NPL",x:analyticsPoints.map(p=>p.roa),y:analyticsPoints.map(p=>p.npl),description:"수익성과 부실여신 비율"},
      {label:"ROA × 예대율",x:analyticsPoints.map(p=>p.roa),y:analyticsPoints.map(p=>p.ldr),description:"수익성과 자금운용 강도"},
      {label:"자산규모 × ROA",x:analyticsPoints.map(p=>p.assetsEok>0?Math.log10(p.assetsEok):null),y:analyticsPoints.map(p=>p.roa),description:"규모의 경제 가능성 (자산 로그값)"},
    ];
    return pairs.map(pair=>{
      const valid=pair.x.map((x,i)=>({x,y:pair.y[i]})).filter((p):p is {x:number;y:number}=>p.x!=null&&p.y!=null&&Number.isFinite(p.x)&&Number.isFinite(p.y));
      const xs=valid.map(p=>p.x),ys=valid.map(p=>p.y);
      const fit=linearRegression(xs,ys);
      return {label:pair.label,description:pair.description,n:valid.length,r:pearsonCorrelation(xs,ys),r2:fit?.r2??null};
    });
  },[analyticsPoints]);

  const regionalRegression = useMemo(() => {
    const rows=regionalModelRows.filter((r)=>r.avgNpl!=null);
    const xs=rows.map((r)=>r.populationChange), ys=rows.map((r)=>r.avgNpl as number);
    const fit=linearRegression(xs,ys);
    const corr=pearsonCorrelation(xs,ys);
    if(!fit || corr==null) return {rows,fit:null,corr:null,line:[] as Array<{x:number;y:number}>};
    const min=Math.min(...xs),max=Math.max(...xs);
    return {rows,fit,corr,line:[{x:min,y:fit.intercept+fit.slope*min},{x:max,y:fit.intercept+fit.slope*max}]};
  },[regionalModelRows]);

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
      t.assets += a; t.count += 1;
    }
    return tiers.map((t) => ({ name: t.label.split(" ")[0], fullLabel: t.label, assetsEok: toEok(t.assets), count: t.count }));
  }, [activeRows]);

  const topProfitRows = useMemo(() => {
    return [...activeRows]
      .sort((a, b) => (valueOf(b, "SQ005:A") ?? 0) - (valueOf(a, "SQ005:A") ?? 0))
      .slice(0, 5)
      .map((r) => ({ cd: r.finance_cd, name: r.finance_nm, region: normalizeRegion(r.region_name, r.city_name) ?? "—", ni: valueOf(r, "SQ005:A") ?? 0, assets: valueOf(r, "SQ003:A") ?? 0 }));
  }, [activeRows]);

  const topNplRows = useMemo(() => [...activeRows].filter((r) => valueOf(r, "SQ007:C") != null).sort((a, b) => (valueOf(b, "SQ007:C") ?? 0) - (valueOf(a, "SQ007:C") ?? 0)).slice(0, 8), [activeRows]);
  const topDebtRows = useMemo(() => [...activeRows].filter((r) => calcLiabilityRatio(r) != null).sort((a, b) => (calcLiabilityRatio(b) ?? 0) - (calcLiabilityRatio(a) ?? 0)).slice(0, 8), [activeRows]);
  const worstLossRows = useMemo(() => [...activeRows].filter((r) => (valueOf(r, "SQ005:A") ?? 0) < 0).sort((a, b) => (valueOf(a, "SQ005:A") ?? 0) - (valueOf(b, "SQ005:A") ?? 0)).slice(0, 8), [activeRows]);
  const benchmarkRows = useMemo(() => analyticsPoints.map((p) => {
    const peers = analyticsPoints.filter((x) => assetTier(x.assetsEok) === assetTier(p.assetsEok));
    const scores = [
      percentileScore(peers.map((x) => x.roa).filter((v): v is number => v != null), p.roa),
      percentileScore(peers.map((x) => x.roe).filter((v): v is number => v != null), p.roe),
      percentileScore(peers.map((x) => x.npl).filter((v): v is number => v != null), p.npl, true),
      percentileScore(peers.map((x) => x.netIncome).filter((v): v is number => v != null), p.netIncome),
    ].filter((v): v is number => v != null);
    return { ...p, tier: assetTier(p.assetsEok), score: scores.length ? Math.round(scores.reduce((a,b)=>a+b,0)/scores.length) : null };
  }).sort((a,b)=>(b.score ?? -1)-(a.score ?? -1)), [analyticsPoints]);

  const riskRows = useMemo(() => analyticsPoints.map((p) => {
    const flags: string[] = []; let score = 0;
    if (p.npl != null && p.npl >= 5) { flags.push("NPL 5% 이상 · 고위험"); score += 50; }
    else if (p.npl != null && p.npl >= 3) { flags.push("NPL 3% 이상 · 주의"); score += 35; }
    if (p.netIncome != null && p.netIncome < 0) { flags.push("당기순손실"); score += 20; }
    if (p.roa != null && p.roa < 0) { flags.push("ROA 음수"); score += 15; }
    if (p.ldr != null && p.ldr >= 100) { flags.push("예대율 100% 이상"); score += 10; }
    return { ...p, score, flags, level: score >= 60 ? "집중" : score >= 30 ? "주의" : "관찰" };
  }).filter((p)=>p.score>0).sort((a,b)=>b.score-a.score || (a.roa ?? 0)-(b.roa ?? 0)), [analyticsPoints]);

  const riskUnratedCount = analyticsPoints.filter((p) => p.netIncome == null || p.roa == null || p.npl == null || p.ldr == null).length;
  const riskNoSignalCount = analyticsPoints.filter((p) => p.netIncome != null && p.roa != null && p.npl != null && p.ldr != null && !riskRows.some((r) => r.cd === p.cd)).length;

  const mergerCandidates = useMemo(() => {
    if (!data) return [];
    const groups = new Map<string, DashboardRow[]>();
    for (const row of data.institutions) {
      const city = (row.city_name || "").trim();
      const reg = normalizeRegion(row.region_name, row.city_name);
      if (!city || !reg) continue;
      const key = reg + "|" + city;
      const group = groups.get(key) || [];
      group.push(row);
      groups.set(key, group);
    }

    const pairs: {
      a: DashboardRow; b: DashboardRow; score: number; city: string; region: string;
      assets: number; ni: number; reasons: string[]; populationChange: number | null;
      farmChange: number | null; avgNpl: number | null;
    }[] = [];

    for (const [key, rows] of groups) {
      if (rows.length < 2) continue;
      const [reg, ...cityParts] = key.split("|");
      const city = cityParts.join("|");
      const regional = regionalChange.find(x => x.name === reg);
      const populationChange = regional?.populationChange ?? null;
      const farmChange = regional?.farmChange ?? null;

      for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
        const left = rows[i], right = rows[j];
        const leftAssets = valueOf(left, "SQ003:A") ?? 0;
        const rightAssets = valueOf(right, "SQ003:A") ?? 0;
        if (leftAssets <= 0 || rightAssets <= 0) continue;

        const leftNi = valueOf(left, "SQ005:A");
        const rightNi = valueOf(right, "SQ005:A");
        const leftNpl = valueOf(left, "SQ007:C");
        const rightNpl = valueOf(right, "SQ007:C");
        const leftRoa = valueOf(left, "SQ008:C");
        const rightRoa = valueOf(right, "SQ008:C");

        // 건전 조합은 핵심 수익성·건전성 지표가 확인되고 모두 양호한 경우로 한정.
        const isHealthy = (ni: number | null, npl: number | null, roa: number | null) =>
          ni != null && npl != null && roa != null && ni >= 0 && npl < 3 && roa >= 0;
        // 지원 필요 조합은 적자·음(-)의 ROA·높은 NPL 중 하나 이상이 확인된 경우.
        const needsSupport = (ni: number | null, npl: number | null, roa: number | null) =>
          (ni != null && ni < 0) || (npl != null && npl >= 3) || (roa != null && roa < 0);

        const leftHealthy = isHealthy(leftNi, leftNpl, leftRoa);
        const rightHealthy = isHealthy(rightNi, rightNpl, rightRoa);
        const leftNeedsSupport = needsSupport(leftNi, leftNpl, leftRoa);
        const rightNeedsSupport = needsSupport(rightNi, rightNpl, rightRoa);

        // 건전-건전 또는 취약-취약 조합은 추천하지 않음.
        if (!((leftHealthy && rightNeedsSupport) || (rightHealthy && leftNeedsSupport))) continue;

        const healthy = leftHealthy ? left : right;
        const weak = leftHealthy ? right : left;
        const healthyNi = leftHealthy ? leftNi! : rightNi!;
        const healthyNpl = leftHealthy ? leftNpl! : rightNpl!;
        const healthyRoa = leftHealthy ? leftRoa! : rightRoa!;
        const weakNi = leftHealthy ? rightNi : leftNi;
        const weakNpl = leftHealthy ? rightNpl : leftNpl;
        const weakRoa = leftHealthy ? rightRoa : leftRoa;

        const sizeSimilarity = Math.min(leftAssets, rightAssets) / Math.max(leftAssets, rightAssets);
        const nplValues = [leftNpl, rightNpl].filter((v): v is number => v != null);
        const avgNpl = nplValues.length ? nplValues.reduce((x, y) => x + y, 0) / nplValues.length : null;

        let score = 35; // 동일 시·군 생활권
        const reasons = [
          `동일 시·군 생활권: ${reg} ${city}`,
          `경영 여력이 있는 ${healthy.finance_nm}과 개선 필요성이 확인된 ${weak.finance_nm}의 상호 보완 구조`,
          `건전 조합 지표 — 순이익 ${fmtKrw(healthyNi)}, ROA ${fmtPercent(healthyRoa, 2)}, NPL ${fmtPercent(healthyNpl, 2)}`,
        ];

        score += 30; // 건전-취약 상호보완 구조
        let weaknessCount = 0;
        if (weakNi != null && weakNi < 0) {
          weaknessCount++;
          reasons.push(`${weak.finance_nm} 당기순손실 ${fmtKrw(weakNi)}: 수익구조 개선 필요`);
        }
        if (weakRoa != null && weakRoa < 0) {
          weaknessCount++;
          reasons.push(`${weak.finance_nm} ROA ${fmtPercent(weakRoa, 2)}: 자산 운용 수익성 개선 필요`);
        }
        if (weakNpl != null && weakNpl >= 3) {
          weaknessCount++;
          reasons.push(`${weak.finance_nm} NPL ${fmtPercent(weakNpl, 2)}: 여신 건전성 관리 필요`);
        }
        score += Math.min(15, weaknessCount * 5);

        if (populationChange != null && populationChange < 0) {
          score += populationChange <= -10 ? 8 : 5;
          reasons.push(`권역 인구 ${fmtPercent(populationChange, 1)} 감소로 영업기반 공동 대응 필요`);
        }
        if (farmChange != null && farmChange < 0) {
          score += farmChange <= -10 ? 7 : 4;
          reasons.push(`권역 농가 ${fmtPercent(farmChange, 1)} 감소로 조합원 기반 보완 필요`);
        }

        score += Math.round(sizeSimilarity * 5);
        reasons.push(`통합 대상 자산 ${fmtKrw(leftAssets)} + ${fmtKrw(rightAssets)}; 자산 규모 유사도 ${fmtPercent(sizeSimilarity * 100, 1)}`);
        reasons.push("합병 전제 검토사항: 건전 조합의 자본·유동성 부담, 부실자산 처리 및 추가 충당금, 조합원·사업장 통합 비용을 별도 실사해야 함");

        pairs.push({
          a: healthy, b: weak, score: Math.min(100, Math.round(score)), city, region: reg,
          assets: leftAssets + rightAssets, ni: (leftNi ?? 0) + (rightNi ?? 0),
          reasons, populationChange, farmChange, avgNpl,
        });
      }
    }

    return pairs.sort((a, b) => b.score - a.score).slice(0, 20);
  }, [data, regionalChange, regionalContext]);

  // 추천 페어와 시뮬레이터는 분리: 사용자가 직접 두 조합을 고르기 전에는 결과를 표시하지 않음.
  const simulatorLeft = mergerLeft;
  const simulatorRight = mergerRight;
  const simulatorRows = simulatorLeft && simulatorRight && simulatorLeft !== simulatorRight
    ? (data?.institutions.filter((r)=>r.finance_cd===simulatorLeft || r.finance_cd===simulatorRight) ?? [])
    : [];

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
    const header = ["코드", "농협명", "권역", "본점 주소", "자산총계(원)", "부채총계(원)", "자본총계(원)", "부채비율(%)", "당기순이익(원)", "ROA(%)", "예대율(%)", "고정이하여신비율(%)"];
    const lines = filtered.map((r) => [
      r.finance_cd, r.finance_nm, normalizeRegion(r.region_name, r.city_name) ?? "", r.address ?? "",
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

  /* 상세 시트용 권역 상대평가 + 5축 레이더 점수 */
  const peerContext = useMemo(() => {
    if (!detail || !data) return null;
    const reg = normalizeRegion(detail.institution.region_name);
    const peers = reg ? data.institutions.filter((r) => normalizeRegion(r.region_name, r.city_name) === reg) : data.institutions;
    const targetRow = data.institutions.find((r) => r.finance_cd === detail.institution.finance_cd);
    if (!targetRow || !peers.length) return null;
    const assetsArr = peers.map((r) => valueOf(r, "SQ003:A") ?? 0);
    const niArr = peers.map((r) => valueOf(r, "SQ005:A") ?? 0);
    const roaArr = peers.map((r) => valueOf(r, "SQ008:C")).filter((v): v is number => v != null);
    const roeArr = peers.map((r) => valueOf(r, "SQ008:D")).filter((v): v is number => v != null);

    const nplArr = peers.map((r) => valueOf(r, "SQ007:C")).filter((v): v is number => v != null);

    return {
      scope: reg ? `${reg} 권역 (${peers.length}개)` : `전국 (${peers.length}개)`,
      assetTop: calcTopPct(assetsArr, valueOf(targetRow, "SQ003:A")),
      niTop: calcTopPct(niArr, valueOf(targetRow, "SQ005:A")),
      roaTop: calcTopPct(roaArr, valueOf(targetRow, "SQ008:C")),
      radar: [
        { metric: "자산규모", score: calcScore(assetsArr, valueOf(targetRow, "SQ003:A")), avg: 50 },
        { metric: "수익성(ROA)", score: calcScore(roaArr, valueOf(targetRow, "SQ008:C")), avg: 50 },
        { metric: "자본효율(ROE)", score: calcScore(roeArr, valueOf(targetRow, "SQ008:D")), avg: 50 },
        { metric: "순이익 창출력", score: calcScore(niArr, valueOf(targetRow, "SQ005:A")), avg: 50 },
        { metric: "여신건전성", score: calcScore(nplArr, valueOf(targetRow, "SQ007:C"), true), avg: 50 },
      ],
      peers,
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
          <button type="button" className="sidebar-brand sidebar-brand-button" aria-label="전국 현황으로 이동" onClick={() => { setTab("overview"); setRegion("ALL"); setDirectoryRegion("ALL"); setDirectoryCity(""); setPage(0); }}><span className="sidebar-brand-mark"><img src="/nh-insight-mark.svg" alt="" /></span><span className="sidebar-brand-copy"><strong>NH INSIGHT</strong><span>NATIONAL AGRICULTURAL FINANCE INTELLIGENCE</span></span></button>
          <div className="sidebar-section-label">MAIN MENU</div>
          <nav className="nav-tabs" role="tablist">
            <Button variant={tab === "overview" ? "secondary" : "ghost"} size="sm" className={`nav-tab ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>전국 현황</Button>
            <Button variant={tab === "analytics" ? "secondary" : "ghost"} size="sm" className={`nav-tab ${tab === "analytics" ? "active" : ""}`} onClick={() => setTab("analytics")}>재무 분석</Button>
            <Button variant={tab === "risk" ? "secondary" : "ghost"} size="sm" className={`nav-tab ${tab === "risk" ? "active" : ""}`} onClick={() => setTab("risk")}>건전성·리스크</Button>
            <Button variant={tab === "benchmark" ? "secondary" : "ghost"} size="sm" className={`nav-tab ${tab === "benchmark" ? "active" : ""}`} onClick={() => setTab("benchmark")}>상대평가</Button>
            <Button variant={tab === "merger" ? "secondary" : "ghost"} size="sm" className={`nav-tab ${tab === "merger" ? "active" : ""}`} onClick={() => setTab("merger")}>합병 후보</Button>
            <Button variant={tab === "directory" ? "secondary" : "ghost"} size="sm" className={`nav-tab ${tab === "directory" ? "active" : ""}`} onClick={() => setTab("directory")}>농협 목록</Button>
            <Button variant={tab === "ranking" ? "secondary" : "ghost"} size="sm" className={`nav-tab ${tab === "ranking" ? "active" : ""}`} onClick={() => setTab("ranking")}>전국 순위</Button>
          </nav>
        </div>
      </header>

      <main className="container">
        {tab !== "overview" && (
          <section className="workspace-page-heading">
            <div className="workspace-heading-copy">
              <span className="workspace-overline">NH INSIGHT / WORKSPACE</span>
              <h1>{tab === "analytics" ? "재무 분석" : tab === "risk" ? "건전성 및 리스크" : tab === "benchmark" ? "동종 조합 상대평가" : tab === "merger" ? "합병 후보 분석" : tab === "ranking" ? "전국 농협 순위" : "지역농협 디렉터리"}</h1>
              <p>{tab === "analytics" ? "전국 지역농협의 수익성·규모·재무구조를 다각도로 분석합니다." : tab === "risk" ? "고정이하여신과 수익성 지표를 바탕으로 잠재 위험을 탐지합니다." : tab === "benchmark" ? "유사한 자산 규모의 조합과 핵심 경영지표를 비교합니다." : tab === "merger" ? "지역 기반의 조합 조합 가능성과 통합 후 규모를 검토합니다." : tab === "ranking" ? "자산·순이익·수익성·건전성 지표별 전국 상위 조합을 확인합니다." : "지역을 선택해 원하는 농협을 찾아 상세 재무정보를 확인합니다."}</p>
            </div>
            <div className="workspace-heading-context">
              <span className="context-label">ANALYSIS SCOPE</span>
              <strong>{region === "ALL" ? "전국 단위" : region + " 권역"}</strong>
              <span>{fmtNumber(data?.institutions?.length ?? 0)}개 조합 데이터</span>
            </div>
          </section>
        )}
        {tab === "overview" && (
          <section className="hero-title-row hero-banner fade-up">
            <div className="hero-copy">
              <span className="eyebrow">NH INSIGHT · FINANCIAL INTELLIGENCE</span>
              <h1>지역농협의 오늘과 내일을 데이터로 읽다</h1>
              <p className="hero-sub">전국 1,190개 지역농협의 재무 현황과 지역별 흐름을 한눈에 확인하세요.</p>
              <div className="hero-actions">
                <button className="hero-action primary" onClick={() => setTab("analytics")}>재무 분석 시작 <span>↗</span></button>
                <button className="hero-action secondary" onClick={() => setTab("directory")}>조합 찾아보기 <span>→</span></button>
                <button className="hero-action ghost" onClick={() => setTab("risk")}>리스크 모니터링 <span>⌁</span></button>
              </div>
            </div>
            <div className="hero-photo" aria-hidden="true" />
          </section>
        )}

        {error && <div className="error-banner">데이터를 불러오지 못했습니다. {error}</div>}
        {loading && <div className="loading-view"><div className="loader" /><div>데이터를 불러오는 중...</div></div>}

        {data && !loading && (
          <>
            {tab === "overview" && summary && (
              <section className="kpi-grid-4">
                <SparkKpiCard label="대상 조합 수" value={`${fmtNumber(summary.count)}개`} sub={region === "ALL" ? "전국 합산" : `${region} 권역`} bars={sparkData.count} onClick={() => setKpiModal("count")} />
                <SparkKpiCard label="총 자산" value={fmtKrw(summary.assets)} sub={`부채 ${fmtKrw(summary.liab)}`} bars={sparkData.assets} onClick={() => setKpiModal("assets")} />
                <SparkKpiCard label="평균 부채비율" value={fmtPercent(summary.liabilityRatio)} sub="부채 ÷ 자본" bars={sparkData.liabRatio} onClick={() => setKpiModal("liabRatio")} />
                <SparkKpiCard label="당기순이익 합계" value={fmtKrw(summary.netIncome)} sub={summary.avgRoa != null ? `평균 ROA ${fmtPercent(summary.avgRoa, 2)}` : "최신 기준"} negative={summary.netIncome < 0} bars={sparkData.netIncome} onClick={() => setKpiModal("netIncome")} />
              </section>
            )}

            {tab === "overview" && (
              <section className="panel regional-intelligence-panel population-dashboard">
                <div className="panel-head"><div><span className="eyebrow-dark">REGIONAL DEMOGRAPHICS</span><h2>지역 인구·농업 기반 데이터</h2><p>인구 규모와 변화 방향, 고령화 및 농업 기반을 한 화면에서 비교합니다.</p></div><span className="method-tag">SGIS · 2020–2025</span></div>
                {regionalContextError ? <div className="empty">지역 통계 조회 오류: {regionalContextError}</div> : regionalChange.length===0 ? <div className="empty">SGIS 지역 통계가 없습니다. D1 적재 상태를 확인해 주세요.</div> : <>
                  <div className="regional-intel-kpis">
                    <div><span>분석 지역</span><strong>{regionalChange.length}개 시도</strong></div>
                    <div><span>인구 감소 지역</span><strong>{regionalChange.filter(x=>(x.populationChange??0)<0).length}개</strong></div>
                    <div><span>농가 감소 지역</span><strong>{regionalChange.filter(x=>(x.farmChange??0)<0).length}개</strong></div>
                    <div><span>기준 연도</span><strong>2020 → 2025</strong></div>
                  </div>
                  <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>시도</th><th>2025 총인구</th><th>인구 증감률</th><th>2025 농가 수</th><th>농가 증감률</th><th>2025 농가 인구</th><th>평균연령</th><th>고령화지수</th><th>노년부양비</th></tr></thead><tbody>
                    {regionalChange.map(x=><tr key={x.name}><td><strong>{x.name}</strong></td><td>{x.latest?fmtNumber(x.latest.population):"—"}</td><td><span className={(x.populationChange??0)<0?"regional-negative":"regional-positive"}>{x.populationChange==null?"—":fmtPercent(x.populationChange,1)}</span></td><td>{x.latest?fmtNumber(x.latest.farmHouseholds):"—"}</td><td><span className={(x.farmChange??0)<0?"regional-negative":"regional-positive"}>{x.farmChange==null?"—":fmtPercent(x.farmChange,1)}</span></td><td>{x.latest?fmtNumber(x.latest.farmPopulation):"—"}</td><td>{fmtNumber(x.latest?.averageAge,1)}세</td><td>{fmtNumber(x.latest?.agingIndex,1)}</td><td>{fmtNumber(x.latest?.oldAgeDependency,1)}%</td></tr>)}
                  </tbody></table></div>
                </>}
                <p className="risk-disclaimer">SGIS 제공 행정구역 통계를 시도 코드 앞 두 자리 기준으로 합산했습니다. 2020년·2025년 통계의 조사 기준 차이와 행정구역 변동에 유의해야 하며, 인구·농가 감소율만으로 지역소멸을 확정하지 않습니다.</p>
              </section>
            )}

            {tab === "overview" && summary && (
              <section className="executive-signals">
                <div className="executive-signal-intro"><span className="signal-overline">NATIONAL MONITOR</span><strong>전국 경영 신호</strong><span>최신 수집 데이터 기준 주요 지표</span></div>
                <div className="executive-signal"><span className="signal-label">평균 NPL</span><strong>{fmtPercent(summary.avgNpl, 2)}</strong><span className="signal-note">고정이하여신 비율</span></div>
                <div className="executive-signal"><span className="signal-label">당기순손실 조합</span><strong>{fmtNumber(summary.lossCount)}<small>개</small></strong><span className="signal-note">전체 {fmtNumber(summary.count)}개 중</span></div>
                <div className="executive-signal"><span className="signal-label">리스크 관찰 대상</span><strong>{fmtNumber(riskRows.length)}<small>개</small></strong><span className="signal-note">복수 위험 신호 포함</span></div>
                <button className="signal-action" onClick={()=>setTab("risk")}>리스크 분석 <span>↗</span></button>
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
                                background: !item ? "#F4F7FB" : ni < 0 ? "rgba(229, 83, 83, 0.18)" : `linear-gradient(135deg, rgba(8, 127, 91, ${0.12 + ratio * 0.62}), rgba(22, 119, 184, ${0.10 + ratio * 0.48}))`,
                                color: !item ? SW_INK_SOFT : ni < 0 ? SW_TERRA_DEEP : isDarkText ? SW_INK : "#FFFFFF",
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
                          <Tooltip cursor={{ fill: "rgba(22, 122, 82, 0.08)" }} content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const d = payload[0].payload;
                            return <div className="chart-tooltip"><div className="chart-tooltip-label">{d.fullLabel}</div><div className="chart-tooltip-row"><span className="chart-tooltip-name">자산 합계</span><span className="chart-tooltip-value">{fmtEokAxis(d.assetsEok)}</span></div><div className="chart-tooltip-row"><span className="chart-tooltip-name">조합 수</span><span className="chart-tooltip-value">{fmtNumber(d.count)}개</span></div></div>;
                          }} />
                          <Bar dataKey="assetsEok" radius={[6, 6, 0, 0]} barSize={36}>{tierStats.map((_, i) => <Cell key={i} fill={TIER_COLORS[i] ?? SW_SAND} />)}</Bar>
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
                          <Tooltip
                            cursor={{ fill: "rgba(22, 122, 82, 0.08)" }}
                            formatter={(v: any) => [fmtEokAxis(Number(v)), "금액"]}
                            contentStyle={DARK_TOOLTIP_STYLE}
                            itemStyle={DARK_TOOLTIP_ITEM}
                            labelStyle={DARK_TOOLTIP_LABEL}
                          />
                          <Bar dataKey="value" radius={[6, 6, 0, 0]} barSize={44}><Cell fill="#087F5B" /><Cell fill="#4CBA88" /><Cell fill="#A3C96C" /></Bar>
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
                          <Tooltip
                            cursor={{ fill: "rgba(22, 122, 82, 0.08)" }}
                            formatter={(v: any) => [fmtEokAxis(Number(v)), "자산"]}
                            contentStyle={DARK_TOOLTIP_STYLE}
                            itemStyle={DARK_TOOLTIP_ITEM}
                            labelStyle={DARK_TOOLTIP_LABEL}
                          />
                          <Bar dataKey="assetsEok" fill="#087F5B" radius={[0, 4, 4, 0]} barSize={16} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* ── 재무 분석 탭 (듀퐁 분해 + 3대 산점도 + 검색 하이라이트/로그 스케일) ── */}
            {tab === "analytics" && summary && (
              <div className="bento-stack fade-up">
                <section className="insight-heading">
                  <div><span className="eyebrow-dark">FINANCIAL INTELLIGENCE / {region === "ALL" ? "NATIONAL" : region}</span><h2>재무 성과를 구조적으로 읽습니다</h2><p>규모 효과와 수익성, 자본 레버리지를 분리해 조합의 재무 포지션을 비교합니다.</p></div>
                  <div className="insight-heading-meta"><span className="live-dot" /> {fmtNumber(analyticsPoints.length)}개 조합 분석 중</div>
                </section>
                <section className="insight-kpi-grid">
                  <div className="insight-kpi"><span>평균 ROA</span><strong>{fmtPercent(summary.avgRoa,2)}</strong><small>공시된 조합 단순 평균</small></div>
                  <div className="insight-kpi"><span>합산 ROE</span><strong>{fmtPercent(summary.impliedRoe,2)}</strong><small>순이익 합계 ÷ 자본 합계</small></div>
                  <div className="insight-kpi"><span>평균 NPL</span><strong>{fmtPercent(summary.avgNpl,2)}</strong><small>공시된 조합 단순 평균</small></div>
                  <div className="insight-kpi"><span>적자 조합 비중</span><strong>{fmtPercent(summary.lossCount/Math.max(summary.count,1)*100,1)}</strong><small>{fmtNumber(summary.lossCount)}개 조합</small></div>
                </section>
                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <h2>듀퐁(DuPont) 수익성 분해</h2>
                      <p>선택 범위 합산 기준 · ROA와 자기자본승수로 ROE를 분해하는 2단계 분석입니다</p>
                    </div>
                  </div>
                  <div className="dupont-equation">
                    <div className="dupont-box"><span>ROE (자기자본이익률)</span><strong>{fmtPercent(summary.impliedRoe, 2)}</strong></div>
                    <div className="dupont-op">=</div>
                    <div className="dupont-box"><span>ROA (총자산이익률)</span><strong>{fmtPercent(summary.impliedRoa, 2)}</strong></div>
                    <div className="dupont-op">×</div>
                    <div className="dupont-box"><span>자기자본승수 (자산÷자본)</span><strong>{fmtNumber(summary.equityMultiplier, 2)}배</strong></div>
                  </div>
                </section>

                <div className="analytics-toolbar analytics-toolbar-enhanced">
                  <div className="analytics-select-row">
                    <label className="analytics-select-field"><span>권역</span><select value={analyticsRegion} onChange={(e)=>{setAnalyticsRegion(e.target.value);setAnalyticsCity("ALL");setAnalyticsInstitutionCd("");}}>
                      <option value="ALL">전국 권역</option>{VALID_REGIONS.map((r)=><option key={r} value={r}>{r}</option>)}
                    </select></label>
                    <label className="analytics-select-field"><span>시·군</span><select value={analyticsCity} onChange={(e)=>{setAnalyticsCity(e.target.value);setAnalyticsInstitutionCd("");}}>
                      <option value="ALL">전체 시·군</option>{analyticsCities.map((city)=><option key={city} value={city}>{city}</option>)}
                    </select></label>
                    <label className="analytics-select-field institution-select-field"><span>농협 선택</span><select value={analyticsInstitutionCd} onChange={(e)=>setAnalyticsInstitutionCd(e.target.value)}>
                      <option value="">농협을 선택하세요</option>{analyticsInstitutions.map((p)=><option key={p.cd} value={p.cd}>{p.name}{p.city.trim() ? ` · ${p.city.trim()}` : ""}</option>)}
                    </select></label>
                  </div>
                  <div className="analytics-search-wrap">
                    <input key={analyticsInstitutionCd || "analytics-search"} className="analytics-search" type="search" placeholder="농협명·시군명·권역·코드 검색 (예: 부천)" defaultValue="" onChange={(e)=>{const value=e.target.value;if(scatterSearchTimer.current!==null)window.clearTimeout(scatterSearchTimer.current);scatterSearchTimer.current=window.setTimeout(()=>setScatterAppliedQuery(value.trim()),220);setAnalyticsInstitutionCd("");}} />
                    {scatterAppliedQuery && <div className="analytics-search-results">
                      <div className="analytics-search-count">{matchedAnalyticsInstitutions.length ? matchedAnalyticsInstitutions.length+"개 검색 결과 · 선택하면 차트에서 강조" : "검색 결과가 없습니다. 권역·시군 선택을 확인해 주세요."}</div>
                      {matchedAnalyticsInstitutions.slice(0,8).map((p)=><button type="button" key={p.cd} onClick={()=>{setAnalyticsRegion(VALID_REGIONS.includes(p.region) ? p.region : "ALL");setAnalyticsCity(p.city?.trim() || "ALL");setAnalyticsInstitutionCd(p.cd);setScatterAppliedQuery("");}}><strong>{p.name}</strong><span>{p.region}{p.city?.trim() ? ` · ${p.city.trim()}` : ""}</span></button>)}
                    </div>}
                  </div>
                  {analyticsInstitutionCd && selectedAnalyticsInstitution && <div className="analytics-selected-chip"><span className="selected-pulse"/>선택됨 <strong>{selectedAnalyticsInstitution.name}</strong><span>{selectedAnalyticsInstitution.region} · {selectedAnalyticsInstitution.city}</span><button type="button" onClick={()=>setAnalyticsInstitutionCd("")}>선택 해제</button></div>}
                  <div className="analytics-chips">
                    {([["ALL", "전체"], ["RISK", "적자·주의"], ["PROFIT", "고수익 알짜"], ["MEGA", "초대형 (1조+)"]] as const).map(([key, label]) => (
                      <button
                        key={key}
                        className={`quick-chip ${scatterMode === key ? "active" : ""}`}
                        onClick={() => setScatterMode(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="sub-tabs">
                    {([60, 150, 350] as const).map((n) => (
                      <button
                        key={n}
                        className={`sub-tab ${scatterLimit === n ? "active" : ""}`}
                        onClick={() => setScatterLimit(n)}
                      >
                        {n === 350 ? "최대" : `상위 ${n}`}
                      </button>
                    ))}
                  </div>
                </div>

                <section className="bento-row-main">
                  <div className="panel">
                    <div className="panel-head">
                      <div>
                        <h2>듀퐁 산점도: 레버리지 vs ROA</h2>
                        <p>우상단(고수익+고레버리지) · 좌상단(본업 알짜) · 점 클릭 시 상세</p>
                      </div>
                    </div>
                    <div className="chart-box" style={{ height: 320 }}>
                      <ResponsiveContainer width="100%" height={320}>
                        <ScatterChart margin={{ top: 12, right: 16, left: 0, bottom: 8 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} />
                          <XAxis type="number" dataKey="mult" name="자기자본승수" unit="배" tick={{ fontSize: 11, fill: SW_INK_SOFT }} />
                          <YAxis type="number" dataKey="roa" name="ROA" unit="%" tick={{ fontSize: 11, fill: SW_INK_SOFT }} width={48} />
                          <ZAxis type="number" dataKey="eqEok" range={[40, 200]} />
                          <ReferenceLine y={0} stroke="#E55353" strokeDasharray="3 3" />
                          <ReferenceLine y={summary.avgRoa ?? 0} stroke="#087F5B" strokeDasharray="5 4" />
                          <ReferenceLine x={summary.equityMultiplier} stroke={SW_INK_SOFT} strokeDasharray="3 3" />
                          <Tooltip cursor={{ strokeDasharray: "3 3" }} content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const d = payload[0].payload;
                            return (
                              <div className="chart-tooltip">
                                <div className="chart-tooltip-label">{d.name} ({d.region})</div>
                                <div>승수: {fmtNumber(d.mult, 2)}배</div>
                                <div>ROA: {fmtPercent(d.roa, 2)}</div>
                                <div>자산: {fmtEokAxis(d.assetsEok)}</div>
                              </div>
                            );
                          }} />
                          <Scatter data={dupontScatter} onClick={(node: any) => node?.cd && openDetail(node.cd)}>
                            {dupontScatter.map((p, i) => {
                              const matched = isScatterMatch(p);
                              return (
                                <Cell
                                  key={i}
                                  fill={(p.roa ?? 0) < 0 ? SW_TERRA_DEEP : SW_SAGE_DEEP}
                                  fillOpacity={scatterKeyword && !matched ? 0.12 : 0.55}
                                  stroke="#FFFFFF"
                                  strokeWidth={0.8}
                                  style={{ cursor: "pointer" }}
                                />
                              );
                            })}
                          </Scatter>
                          {selectedAnalyticsInstitution && selectedAnalyticsInstitution.mult != null && selectedAnalyticsInstitution.mult > 0 && selectedAnalyticsInstitution.mult < 35 && selectedAnalyticsInstitution.roa != null && selectedAnalyticsInstitution.roa > -10 && selectedAnalyticsInstitution.roa < 10 && (
                            <Scatter data={[selectedAnalyticsInstitution]} isAnimationActive={false} onClick={(node: any) => node?.cd && openDetail(node.cd)} shape={(props: any) => <g><circle cx={props.cx} cy={props.cy} r={15} fill="rgba(244,180,0,.22)" /><circle cx={props.cx} cy={props.cy} r={9} fill="#F4B400" stroke="#FFFFFF" strokeWidth={3} /><circle cx={props.cx} cy={props.cy} r={3.5} fill="#087F5B" /></g>} />
                          )}
                        </ScatterChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="panel">
                    <div className="panel-head">
                      <div>
                        <h2>규모(자산) vs 수익성(ROA)</h2>
                        <p>로그 스케일 적용 · 소형~초대형 겹침 최소화</p>
                      </div>
                    </div>
                    <div className="chart-box" style={{ height: 320 }}>
                      <ResponsiveContainer width="100%" height={320}>
                        <ScatterChart margin={{ top: 12, right: 16, left: 0, bottom: 8 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} />
                          <XAxis
                            type="number"
                            dataKey="assetsEok"
                            name="총자산"
                            scale="log"
                            domain={["auto", "auto"]}
                            tickFormatter={(v) => fmtEokAxis(Number(v))}
                            tick={{ fontSize: 11, fill: SW_INK_SOFT }}
                          />
                          <YAxis type="number" dataKey="roa" name="ROA" unit="%" tick={{ fontSize: 11, fill: SW_INK_SOFT }} width={48} />
                          <ReferenceLine y={0} stroke="#E55353" strokeDasharray="3 3" />
                          <Tooltip content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const d = payload[0].payload;
                            return (
                              <div className="chart-tooltip">
                                <div className="chart-tooltip-label">{d.name} ({d.region})</div>
                                <div>자산: {fmtEokAxis(d.assetsEok)}</div>
                                <div>ROA: {fmtPercent(d.roa, 2)}</div>
                                <div>순이익: {fmtEokAxis(d.niEok)}</div>
                              </div>
                            );
                          }} />
                          <Scatter data={sizeProfitScatter} onClick={(node: any) => node?.cd && openDetail(node.cd)}>
                            {sizeProfitScatter.map((p, i) => {
                              const matched = isScatterMatch(p);
                              const highlighted = Boolean(analyticsInstitutionCd) ? p.cd === analyticsInstitutionCd : Boolean(scatterKeyword) && matched;
                              return (
                                <Cell
                                  key={i}
                                  fill={(p.roa ?? 0) < 0 ? SW_TERRA : SW_SAGE_DEEP}
                                  fillOpacity={scatterKeyword && !matched ? 0.10 : 0.48}
                                  stroke={highlighted ? "#F4B400" : "#FFFFFF"}
                                  strokeWidth={highlighted ? 4 : 0.8}
                                  style={{ cursor: "pointer", filter: highlighted ? "drop-shadow(0 0 5px rgba(244,180,0,.95))" : undefined }}
                                />
                              );
                            })}
                          </Scatter>
                          {selectedAnalyticsInstitution && selectedAnalyticsInstitution.assetsEok >= 100 && selectedAnalyticsInstitution.roa != null && selectedAnalyticsInstitution.roa > -10 && selectedAnalyticsInstitution.roa < 10 && (
                            <Scatter data={[selectedAnalyticsInstitution]} isAnimationActive={false} onClick={(node: any) => node?.cd && openDetail(node.cd)} shape={(props: any) => <g><circle cx={props.cx} cy={props.cy} r={15} fill="rgba(244,180,0,.22)" /><circle cx={props.cx} cy={props.cy} r={9} fill="#F4B400" stroke="#FFFFFF" strokeWidth={3} /><circle cx={props.cx} cy={props.cy} r={3.5} fill="#087F5B" /></g>} />
                          )}
                        </ScatterChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <h2>유동성 × 여신 건전성 매트릭스 (예대율 × NPL)</h2>
                      <p>우상단(예대율 높음 + NPL 높음)이 우선 확인 구간입니다</p>
                    </div>
                  </div>
                  <div className="chart-box" style={{ height: 300 }}>
                    <ResponsiveContainer width="100%" height={300}>
                      <ScatterChart margin={{ top: 12, right: 20, left: 0, bottom: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} />
                        <XAxis type="number" dataKey="ldr" name="예대율" unit="%" tick={{ fontSize: 11, fill: SW_INK_SOFT }} />
                        <YAxis type="number" dataKey="npl" name="NPL" unit="%" tick={{ fontSize: 11, fill: SW_INK_SOFT }} width={48} />
                        <ReferenceLine x={100} stroke="#E55353" strokeDasharray="3 3" />
                        <ReferenceLine y={3} stroke="#E55353" strokeDasharray="3 3" />
                        <Tooltip content={({ active, payload }) => {
                          if (!active || !payload?.length) return null;
                          const d = payload[0].payload;
                          return (
                            <div className="chart-tooltip">
                              <div className="chart-tooltip-label">{d.name} ({d.region})</div>
                              <div>예대율: {fmtPercent(d.ldr)}</div>
                              <div>NPL: {fmtPercent(d.npl, 2)}</div>
                            </div>
                          );
                        }} />
                        <Scatter data={riskMatrixScatter} onClick={(node: any) => node?.cd && openDetail(node.cd)}>
                          {riskMatrixScatter.map((p, i) => {
                            const matched = isScatterMatch(p);
                            const highlighted = Boolean(analyticsInstitutionCd) ? p.cd === analyticsInstitutionCd : Boolean(scatterKeyword) && matched;
                            return (
                              <Cell
                                key={i}
                                fill={(p.npl ?? 0) >= 3 || (p.ldr ?? 0) >= 100 ? SW_TERRA_DEEP : SW_SAGE_DEEP}
                                fillOpacity={scatterKeyword && !matched ? 0.10 : 0.48}
                                stroke={highlighted ? "#F4B400" : "#FFFFFF"}
                                strokeWidth={highlighted ? 4 : 0.8}
                                style={{ cursor: "pointer", filter: highlighted ? "drop-shadow(0 0 5px rgba(244,180,0,.95))" : undefined }}
                              />
                            );
                          })}
                        </Scatter>
                        {selectedAnalyticsInstitution && selectedAnalyticsInstitution.ldr != null && selectedAnalyticsInstitution.ldr > 0 && selectedAnalyticsInstitution.ldr < 250 && selectedAnalyticsInstitution.npl != null && selectedAnalyticsInstitution.npl >= 0 && selectedAnalyticsInstitution.npl < 25 && (
                          <Scatter data={[selectedAnalyticsInstitution]} isAnimationActive={false} onClick={(node: any) => node?.cd && openDetail(node.cd)} shape={(props: any) => <g><circle cx={props.cx} cy={props.cy} r={15} fill="rgba(244,180,0,.22)" /><circle cx={props.cx} cy={props.cy} r={9} fill="#F4B400" stroke="#FFFFFF" strokeWidth={3} /><circle cx={props.cx} cy={props.cy} r={3.5} fill="#087F5B" /></g>} />
                        )}
                      </ScatterChart>
                    </ResponsiveContainer>
                  </div>
                </section>
                <section className="panel">
                  <div className="panel-head"><div><h2>수익성 × 유동성 포지셔닝</h2><p>각 축의 중앙값을 기준으로 조합을 네 그룹으로 분류합니다.</p></div><span className="method-tag">중앙값 기준</span></div>
                  <div className="position-grid">
                    {(() => {
                      const roas=analyticsPoints.map((p)=>p.roa).filter((v):v is number=>v!=null).sort((a,b)=>a-b);
                      const debts=analyticsPoints.map((p)=>p.ldr).filter((v):v is number=>v!=null).sort((a,b)=>a-b);
                      const median=(xs:number[])=>xs.length?xs[Math.floor(xs.length/2)]:0;
                      const rm=median(roas),dm=median(debts);
                      const groups=[
                        {title:"우량 수익형",desc:"ROA 상위 · 예대율 하위",color:"blue",test:(p:typeof analyticsPoints[number])=>(p.roa??-Infinity)>=rm&&(p.ldr??Infinity)<=dm},
                        {title:"레버리지 수익형",desc:"ROA 상위 · 예대율 상위",color:"violet",test:(p:typeof analyticsPoints[number])=>(p.roa??-Infinity)>=rm&&(p.ldr??-Infinity)>dm},
                        {title:"개선 필요형",desc:"ROA 하위 · 예대율 상위",color:"red",test:(p:typeof analyticsPoints[number])=>(p.roa??Infinity)<rm&&(p.ldr??-Infinity)>dm},
                        {title:"저수익 안정형",desc:"ROA 하위 · 예대율 하위",color:"teal",test:(p:typeof analyticsPoints[number])=>(p.roa??Infinity)<rm&&(p.ldr??Infinity)<=dm}
                      ];
                      return groups.map((g)=><div key={g.title} className={"position-card "+g.color}><strong>{fmtNumber(analyticsPoints.filter(g.test).length)}개</strong><span>{g.title}</span><small>{g.desc}</small></div>);
                    })()}
                  </div>
                </section>
                <section className="panel">
                  <div className="panel-head"><div><h2>전국 재무상태표 비교</h2><p>자산·부채·자본 규모 기준 상위 60개 조합 · 단위 원</p></div><span className="method-tag">재무상태표</span></div>
                  <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>조합</th><th>권역</th><th>자산총계</th><th>부채총계</th><th>자본총계</th><th>부채/자본</th></tr></thead><tbody>
                    {[...analyticsPoints].sort((a,b)=>b.assetsEok-a.assetsEok).slice(0,60).map(p=><tr key={p.cd} onClick={()=>openDetail(p.cd)}><td><strong>{p.name}</strong></td><td>{p.region}</td><td>{fmtKrw(p.assetsEok*100_000_000)}</td><td>{fmtKrw(p.liabilities)}</td><td>{fmtKrw(p.equity)}</td><td>{p.equity&&p.liabilities!=null?fmtPercent(p.liabilities/p.equity*100,1):"—"}</td></tr>)}
                  </tbody></table></div>
                </section>
                <section className="panel">
                  <div className="panel-head"><div><h2>수익성·경영효율 비교</h2><p>ROA·ROE·순이익·예대율·NPL을 함께 비교합니다.</p></div><span className="method-tag">수익성</span></div>
                  <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>조합</th><th>ROA</th><th>ROE</th><th>당기순이익</th><th>예대율</th><th>NPL</th></tr></thead><tbody>
                    {[...analyticsPoints].sort((a,b)=>(b.roa??-Infinity)-(a.roa??-Infinity)).slice(0,60).map(p=><tr key={p.cd} onClick={()=>openDetail(p.cd)}><td><strong>{p.name}</strong></td><td>{fmtPercent(p.roa,2)}</td><td>{fmtPercent(p.roe,2)}</td><td>{fmtKrw(p.netIncome)}</td><td>{fmtPercent(p.ldr,1)}</td><td>{fmtPercent(p.npl,2)}</td></tr>)}
                  </tbody></table></div>
                </section>
                <section className="panel">
                  <div className="panel-head"><div><h2>지역별 재무 포지션</h2><p>권역별 자산규모와 순이익, 자본완충력 비교</p></div></div>
                  <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>권역</th><th>조합 수</th><th>자산 합계</th><th>순이익 합계</th><th>부채/자본</th></tr></thead><tbody>
                    {regionStats.map(x=><tr key={x.name}><td><strong>{x.name}</strong></td><td>{fmtNumber(x.count)}개</td><td>{fmtKrw(x.assets)}</td><td>{fmtKrw(x.netIncome)}</td><td>{x.eq>0?fmtPercent(x.liab/x.eq*100,1):"—"}</td></tr>)}
                  </tbody></table></div>
                </section>
              </div>
            )}

            {tab === "risk" && summary && (
              <div className="bento-stack fade-up">
                <section className="insight-heading risk-heading"><div><span className="eyebrow-dark">RISK INTELLIGENCE / EARLY WARNING</span><h2>주의 신호를 먼저 발견합니다</h2><p>고정이하여신비율(NPL)을 핵심으로 손익·수익성·유동성을 함께 보는 탐색용 조기경보입니다.</p></div><div className="insight-heading-meta"><span className="risk-pulse" /> {fmtNumber(riskRows.length)}개 조합 신호 감지</div></section>
                <div className="risk-disclaimer">화면 내 선별 기준: NPL 3~5%는 35점, NPL 5% 이상은 50점으로 반영하며 적자 20점, ROA 음수 15점, 예대율 100% 이상 10점을 더합니다. NPL을 가장 큰 비중으로 평가합니다. 법정 경영실태평가·감독규정 기준이나 부실 예측모형을 의미하지 않습니다.</div>
                <section className="risk-score-grid">
                  <div className="risk-score-card high"><span>집중 관리</span><strong>{fmtNumber(riskRows.filter((r)=>r.score>=60).length)}개</strong><small>경보 점수 60점 이상</small></div>
                  <div className="risk-score-card medium"><span>주의 관찰</span><strong>{fmtNumber(riskRows.filter((r)=>r.score>=30&&r.score<60).length)}개</strong><small>경보 점수 30~59점</small></div>
                  <div className="risk-score-card low"><span>단일 신호</span><strong>{fmtNumber(riskRows.filter((r)=>r.score>0&&r.score<30).length)}개</strong><small>1개 지표에서 기준 초과</small></div>
                  <div className="risk-score-card neutral"><span>기준 내 · 지표 확인 완료</span><strong>{fmtNumber(riskNoSignalCount)}개</strong><small>핵심 4개 지표가 모두 확인된 조합</small></div>
                </section>
                <section className="panel"><div className="panel-head"><div><h2>우선 확인 대상</h2><p>여러 위험 신호가 동시에 나타난 순서 · 조합 클릭 시 상세 분석</p></div><span className="method-tag">최대 20개 표시</span></div>
                  <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>조합</th><th>지역</th><th>점수</th><th>감지 신호</th><th>ROA</th><th>NPL</th><th>예대율</th></tr></thead><tbody>
                    {riskRows.slice(0,20).map((r)=><tr key={r.cd} onClick={()=>openDetail(r.cd)}><td><strong>{r.name}</strong></td><td>{r.region}</td><td><span className={"risk-level "+(r.score>=60?"high":r.score>=30?"medium":"low")}>{r.score}점 · {r.level}</span></td><td><div className="flag-list">{r.flags.map((f)=><span key={f}>{f}</span>)}</div></td><td>{fmtPercent(r.roa,2)}</td><td>{fmtPercent(r.npl,2)}</td><td>{fmtPercent(r.ldr,1)}</td></tr>)}
                    {riskRows.length===0&&<tr><td colSpan={7} className="empty">현재 기준으로 감지된 신호가 없습니다.</td></tr>}
                  </tbody></table></div>
                </section>
                <div className="risk-disclaimer">추가 확인이 필요한 조합: 핵심 4개 지표 중 하나 이상이 공시되지 않은 조합 {fmtNumber(riskUnratedCount)}개. 미공시 항목은 위험 신호가 없는 것으로 간주하지 않습니다.</div>
                <section className="kpi-grid-4">
                  <div className="panel"><div className="spark-label">당기순손실 (적자) 조합</div><div className="spark-value neg">{fmtNumber(summary.lossCount)}개</div><div className="spark-sub">전체의 {fmtPercent((summary.lossCount / Math.max(summary.count, 1)) * 100)}</div></div>                  <div className="panel"><div className="spark-label">NPL 3% 이상 조합</div><div className="spark-value" style={{ color: SW_TERRA_DEEP }}>{fmtNumber(activeRows.filter((r) => (valueOf(r, "SQ007:C") ?? 0) >= 3).length)}개</div><div className="spark-sub">고정이하여신비율 기준</div></div>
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
                          <div className="rank-sub">{normalizeRegion(r.region_name, r.city_name) ?? "—"} · 자산 {fmtKrw(valueOf(r, "SQ003:A"))}</div>
                        </button>
                      ))}
                      {worstLossRows.length === 0 && <div className="empty">적자 조합이 없습니다.</div>}
                    </div>
                  </div>
                  <div className="panel">
                    <div className="panel-head"><div><h2>예대율 상위 Top 8</h2><p>예수금 대비 대출금 비율</p></div></div>
                    <div className="rank-list">
                      {[...activeRows].filter((r) => valueOf(r, "SQ009:C") != null).sort((a,b) => (valueOf(b,"SQ009:C") ?? 0) - (valueOf(a,"SQ009:C") ?? 0)).slice(0,8).map((r, i) => (
                        <button key={r.finance_cd} className="rank-item" onClick={() => openDetail(r.finance_cd)}>
                          <div className="rank-top"><span className="rank-num" style={{ background: SW_DUSK }}>{i + 1}</span><span className="rank-name">{r.finance_nm}</span><span className="rank-val" style={{ color: SW_TERRA_DEEP }}>{fmtPercent(valueOf(r, "SQ009:C"))}</span></div>
                          <div className="rank-sub">{normalizeRegion(r.region_name, r.city_name) ?? "—"} · 자본 {fmtKrw(valueOf(r, "SQ004:AA"))}</div>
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
                          <div className="rank-sub">{normalizeRegion(r.region_name, r.city_name) ?? "—"} · 예대율 {fmtPercent(valueOf(r, "SQ009:C"))}</div>
                        </button>
                      ))}
                      {topNplRows.length === 0 && <div className="empty">NPL 데이터가 없습니다.</div>}
                    </div>
                  </div>
                </section>
                <section className="panel">
                  <div className="panel-head"><div><h2>지역 농업·인구 기반 데이터</h2><p>SGIS 농림어업총조사·총조사 주요지표. 농협의 영업기반을 지역 단위로 비교합니다.</p></div><span className="method-tag">2020 / 2025</span></div>
                  {regionalContextError ? <div className="empty">지역 통계 조회 오류: {regionalContextError}</div> : regionalContext.length===0 ? <div className="empty">지역 통계가 아직 D1에 적재되지 않았습니다. SGIS 수집 스크립트를 실행하면 표시됩니다.</div> : <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>지역</th><th>연도</th><th>농가 수</th><th>농가 인구</th><th>총인구</th><th>노령화지수</th></tr></thead><tbody>
                    {Array.from(new Map(regionalContext.map(x=>[x.year+"|"+x.adm_cd,x])).values()).sort((a,b)=>a.adm_nm.localeCompare(b.adm_nm,"ko")||a.year-b.year).map((x)=>{
                      const group=regionalContext.filter(y=>y.year===x.year&&y.adm_cd===x.adm_cd);
                      const val=(key:string)=>group.find(y=>y.metric_key===key)?.metric_value;
                      return <tr key={x.year+"-"+x.adm_cd}><td><strong>{x.adm_nm}</strong></td><td>{x.year}</td><td>{fmtNumber(val("farm_households"))}</td><td>{fmtNumber(val("farm_population"))}</td><td>{fmtNumber(val("total_population"))}</td><td>{fmtNumber(val("aging_index"),1)}</td></tr>;
                    })}
                  </tbody></table></div>}
                  <p className="risk-disclaimer">지역 단위 농가·인구 통계는 조합별 대출건전성 지표가 아닙니다. 해당 농협의 관할구역과 행정구역을 매칭한 뒤 영업기반·지역소멸 위험을 보조적으로 해석해야 합니다.</p>
                </section>
                <section className="panel">
                  <div className="panel-head"><div><h2>건전성 종합 모니터링</h2><p>NPL·예대율·수익성·손익을 한 행에서 비교합니다. 미공시 값은 공란으로 둡니다.</p></div><span className="method-tag">위험 신호 우선 정렬</span></div>
                  <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>조합</th><th>권역</th><th>NPL</th><th>예대율</th><th>ROA</th><th>당기순이익</th><th>경보</th></tr></thead><tbody>
                    {[...analyticsPoints].sort((a,b)=>(b.npl??-1)-(a.npl??-1)).slice(0,60).map((p)=><tr key={p.cd} onClick={()=>openDetail(p.cd)}><td><strong>{p.name}</strong></td><td>{p.region}</td><td>{fmtPercent(p.npl,2)}</td><td>{fmtPercent(p.ldr,1)}</td><td>{fmtPercent(p.roa,2)}</td><td>{fmtKrw(p.netIncome)}</td><td>{riskRows.find((r)=>r.cd===p.cd)?.level ?? (p.npl==null?"자료없음":"기준 내")}</td></tr>)}
                  </tbody></table></div>
                </section>
                <section className="panel">
                  <div className="panel-head"><div><h2>위험 신호별 분포</h2><p>지표별 기준 초과 조합 수 · 복수 신호 중복 집계</p></div></div>
                  <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>위험 지표</th><th>선별 기준</th><th>해당 조합</th><th>해석</th></tr></thead><tbody>
                    <tr><td><strong>고정이하여신</strong></td><td>NPL ≥ 5%</td><td>{fmtNumber(analyticsPoints.filter(p=>p.npl!=null&&p.npl>=5).length)}개</td><td>여신 자산건전성 집중 점검</td></tr>
                    <tr><td><strong>고정이하여신</strong></td><td>3% ≤ NPL &lt; 5%</td><td>{fmtNumber(analyticsPoints.filter(p=>p.npl!=null&&p.npl>=3&&p.npl<5).length)}개</td><td>연체 전이 및 충당금 확인</td></tr>
                    <tr><td><strong>유동성 프록시</strong></td><td>예대율 ≥ 100%</td><td>{fmtNumber(analyticsPoints.filter(p=>p.ldr!=null&&p.ldr>=100).length)}개</td><td>예수금 대비 대출 운용 부담 확인</td></tr>
                    <tr><td><strong>수익성</strong></td><td>ROA &lt; 0%</td><td>{fmtNumber(analyticsPoints.filter(p=>p.roa!=null&&p.roa<0).length)}개</td><td>자산 수익창출력 악화</td></tr>
                    <tr><td><strong>손익</strong></td><td>당기순손실</td><td>{fmtNumber(analyticsPoints.filter(p=>p.netIncome!=null&&p.netIncome<0).length)}개</td><td>일회성·구조적 적자 구분 필요</td></tr>
                  </tbody></table></div>
                </section>
              </div>
            )}

            {tab === "benchmark" && (
              <div className="bento-stack fade-up">
                <section className="insight-heading"><div><span className="eyebrow-dark">PEER BENCHMARK / SIZE ADJUSTED</span><h2>비슷한 규모의 조합과 비교합니다</h2><p>자산 규모 구간이 같은 조합을 비교집단으로 삼아 수익성과 건전성의 상대 위치를 계산합니다.</p></div><div className="insight-heading-meta">{fmtNumber(benchmarkRows.length)}개 평가 대상</div></section>
                <div className="risk-disclaimer">종합점수는 ROA·ROE·NPL·당기순이익의 비교집단 내 백분위 평균입니다. 순이익은 동일 자산규모 구간 안에서 비교합니다. 공식 경영평가 등급이 아니며 결측 지표는 계산에서 제외합니다. 규모 구간: 소형 2천억 미만 / 중형 2천억~5천억 / 대형 5천억~1조 / 초대형 1조 이상.</div>
                <section className="insight-kpi-grid">
                  <div className="insight-kpi"><span>평가 대상</span><strong>{fmtNumber(benchmarkRows.filter((r)=>r.score!=null).length)}개</strong><small>4개 지표 중 1개 이상 확보</small></div>
                  <div className="insight-kpi"><span>상위 10%</span><strong>{fmtNumber(benchmarkRows.filter((r)=>(r.score??0)>=90).length)}개</strong><small>규모 구간 내 상대점수</small></div>
                  <div className="insight-kpi"><span>평균 상대점수</span><strong>{fmtNumber(benchmarkRows.filter((r)=>r.score!=null).reduce((s,r)=>s+(r.score??0),0)/Math.max(1,benchmarkRows.filter((r)=>r.score!=null).length),1)}점</strong><small>백분위 평균</small></div>
                  <div className="insight-kpi"><span>비교 규모 구간</span><strong>4개</strong><small>자산총계 기준</small></div>
                </section>
                <section className="panel"><div className="panel-head"><div><h2>전국 상대평가 순위</h2><p>행을 선택하면 해당 조합의 상세 재무정보를 확인합니다.</p></div></div>
                  <div className="risk-table-wrap"><table className="insight-table"><thead><tr><th>순위</th><th>조합</th><th>권역</th><th>규모</th><th>종합점수</th><th>ROA</th><th>ROE</th><th>NPL</th><th>당기순이익</th></tr></thead><tbody>
                    {benchmarkRows.slice(0,100).map((r,i)=><tr key={r.cd} onClick={()=>openDetail(r.cd)}><td>{i+1}</td><td><strong>{r.name}</strong></td><td>{r.region}</td><td>{r.tier}</td><td><span className="benchmark-score">{r.score==null?"평가불가":r.score+"점"}</span></td><td>{fmtPercent(r.roa,2)}</td><td>{fmtPercent(r.roe,2)}</td><td>{fmtPercent(r.npl,2)}</td><td>{fmtKrw(r.netIncome)}</td></tr>)}
                  </tbody></table></div>
                </section>
              </div>
            )}

            {tab === "merger" && (
              <div className="bento-stack fade-up">
                <section className="insight-heading"><div><span className="eyebrow-dark">MERGER SCOUT / DATA-DRIVEN</span><h2>인근 생활권 기반 합병 후보 추천 TOP 20</h2><p>동일 시·군 생활권에서 건전 조합과 경영개선 필요 조합의 상호보완 가능성을 중심으로 최대 20개 페어를 추천합니다.</p></div><div className="insight-heading-meta">{fmtNumber(mergerCandidates.length)}개 후보 표시</div></section>
                <div className="risk-disclaimer">추천 점수는 본점 주소로 보정한 동일 시·군 여부(생활권 대리변수), 2020~2025 인구·농가 변화, 2025 고령화지수, 손익·ROA·NPL 및 자산 규모 보완성을 활용한 1차 스크리닝입니다. 좌표 기반 실제 거리·관할구역 중첩·조합원 의사·사업 실사·법률 요건은 미반영이며, 합병 적합성이나 추진 가능성을 확정하는 점수가 아닙니다.</div>
                <section className="insight-kpi-grid">
                  <div className="insight-kpi"><span>1차 추천 후보 쌍</span><strong>{fmtNumber(mergerCandidates.length)}개</strong><small>본점 주소 기반 시·군 분류</small></div>
                  <div className="insight-kpi"><span>표시 후보 합산 자산</span><strong>{fmtKrw(mergerCandidates.reduce((s,p)=>s+p.assets,0))}</strong><small>후보 쌍 단순 합계</small></div>
                  <div className="insight-kpi"><span>적자 포함 후보</span><strong>{fmtNumber(mergerCandidates.filter((p)=>(valueOf(p.a,"SQ005:A")??0)<0||(valueOf(p.b,"SQ005:A")??0)<0).length)}쌍</strong><small>한 곳 이상 적자</small></div>
                  <div className="insight-kpi"><span>추천 기준</span><strong>인구·재무 복합</strong><small>생활권·인구·농가·건전성</small></div>
                </section>
                <section className="panel"><div className="panel-head"><div><h2>AI 추천 합병 후보 페어</h2><p>건전 조합과 경영개선 필요 조합의 상호보완 가능성을 우선 검토합니다. 건전-건전 또는 취약-취약 조합은 추천 대상에서 제외하며, 후보 페어 자체는 선택할 수 없습니다.</p></div></div>
                  <div className="candidate-grid">{mergerCandidates.map((p,i)=><div className="candidate-card" key={p.a.finance_cd+"-"+p.b.finance_cd}><div className="candidate-top"><span>AI 추천 {i+1}순위</span><strong>{p.score}점 / 100점</strong></div><div className="candidate-pair candidate-pair-static"><span>{p.a.finance_nm}</span><b>+</b><span>{p.b.finance_nm}</span></div><div className="candidate-meta">{p.region} · {p.city} · 합산 자산 {fmtKrw(p.assets)} · 순이익 {fmtKrw(p.ni)}</div><div className="candidate-meta">본점 주소 · {p.a.address || "주소 미수집"} ↔ {p.b.address || "주소 미수집"}</div><div className="candidate-recommendation"><strong>추천 이유</strong><ul>{p.reasons.map((reason,ri)=><li key={ri}>{reason}</li>)}</ul></div><div className="candidate-demographics"><span>인구 증감 <b>{p.populationChange==null?"자료 없음":fmtPercent(p.populationChange,1)}</b></span><span>농가 증감 <b>{p.farmChange==null?"자료 없음":fmtPercent(p.farmChange,1)}</b></span><span>평균 NPL <b>{fmtPercent(p.avgNpl,2)}</b></span></div></div>)}
                  {mergerCandidates.length===0&&<div className="empty">현재 데이터에서 비교 가능한 추천 후보 페어가 없습니다.</div>}</div>
                </section>
                <section className="panel merger-simulator-panel" id="merger-simulator">
                  <div className="panel-head"><div><span className="eyebrow-dark">CUSTOM MERGER SCENARIO</span><h2>직접 선택형 합병 시뮬레이터</h2><p>위 추천 페어와 별개로 본인이 전국 농협 두 곳을 직접 선택해 통합 후 재무구조와 시너지 가정을 확인할 수 있습니다.</p></div></div>
                  <div className="merger-simulator-selectors">
                    <label>존속·통합 대상 A<select value={simulatorLeft} onChange={(e)=>setMergerLeft(e.target.value)}>
                      {(data?.institutions ?? []).map((r)=><option key={r.finance_cd} value={r.finance_cd}>{r.finance_nm} · {normalizeRegion(r.region_name,r.city_name) ?? "권역 미상"} · {r.city_name ?? "시군 미상"}</option>)}
                    </select></label>
                    <span className="merger-simulator-plus">+</span>
                    <label>합병 대상 B<select value={simulatorRight} onChange={(e)=>setMergerRight(e.target.value)}>
                      {(data?.institutions ?? []).map((r)=><option key={r.finance_cd} value={r.finance_cd}>{r.finance_nm} · {normalizeRegion(r.region_name,r.city_name) ?? "권역 미상"} · {r.city_name ?? "시군 미상"}</option>)}
                    </select></label>
                    <button className="btn btn-secondary" onClick={()=>{setMergerLeft("");setMergerRight("");}}>선택 초기화</button>
                  </div>
                  {simulatorRows.length>=2 ? <MergerContent rows={simulatorRows} allRows={data?.institutions ?? []}/> : <div className="merger-empty-state">위에서 서로 다른 농협 두 곳을 직접 선택하면 합병 시뮬레이션이 표시됩니다.</div> }
                </section>
              </div>
            )}

            {tab === "directory" && (
              <section className="directory-section fade-up">
                <div className="directory-explorer panel">
                  <div className="directory-explorer-head">
                    <div><span className="eyebrow-dark">COOPERATIVE THEATER</span><h2>농협 선택</h2><p>지역을 고르고, 해당 지역의 농협 목록에서 원하는 조합을 선택하세요.</p></div>
                    <div className="directory-total-count"><strong>{fmtNumber(directoryFiltered.length)}</strong><span>개 조합</span></div>
                  </div>
                  <div className="cinema-region-grid">
                    <button className={`cinema-region-tile ${directoryRegion==="ALL"?"selected":""}`} onClick={()=>{setDirectoryRegion("ALL");setDirectoryCity("");setPage(0);}}>
                      <span className="cinema-tile-kicker">NATIONWIDE</span><strong>전국</strong><small>{fmtNumber(data.institutions.length)}개 농협</small>
                    </button>
                    {directoryRegions.map((item)=><button key={item.name} className={`cinema-region-tile ${directoryRegion===item.name?"selected":""}`} onClick={()=>{setDirectoryRegion(item.name);setDirectoryCity("");setPage(0);}}>
                      <span className="cinema-tile-kicker">REGION</span><strong>{item.name}</strong><small>{fmtNumber(item.count)}개 농협</small>
                    </button>)}
                  </div>
                  {directoryRegion!=="ALL" && <section className="cinema-region-summary">
                    <div className="cinema-region-summary-head"><div><span className="eyebrow-dark">REGIONAL SNAPSHOT</span><h3>{directoryRegion} 지역 현황</h3><p>선택한 권역의 농협 규모와 주요 조합을 요약했습니다.</p></div><strong>{fmtNumber(selectedRegionRows.length)}개 조합</strong></div>
                    <div className="cinema-region-kpis">
                      <div><span>총자산 합계</span><strong>{fmtKrw(selectedRegionSummary.assets)}</strong></div>
                      <div><span>당기순이익 합계</span><strong>{fmtKrw(selectedRegionSummary.netIncome)}</strong></div>
                      <div><span>평균 ROA</span><strong>{fmtPercent(selectedRegionSummary.avgRoa,2)}</strong></div>
                    </div>
                    <div className="cinema-region-top"><span>자산 규모 상위 조합</span>{selectedRegionSummary.top.map((r,i)=><button key={r.finance_cd} onClick={()=>openDetail(r.finance_cd)}><b>{i+1}</b><strong>{r.finance_nm}</strong><small>{fmtKrw(valueOf(r,"SQ003:A"))}</small></button>)}</div>
                  </section>}
                  {directoryRegion!=="ALL" && <div className="cinema-city-section">
                    <div className="cinema-section-title"><strong>{directoryRegion} 세부 지역</strong><span>시·군·구 선택</span></div>
                    <div className="cinema-city-grid">
                      <button className={`cinema-city-tile ${!directoryCity?"selected":""}`} onClick={()=>{setDirectoryCity("");setPage(0);}}>전체 <small>{fmtNumber(directoryRegions.find(x=>x.name===directoryRegion)?.count??0)}개</small></button>
                      {directoryCities.map(item=><button key={item.name} className={`cinema-city-tile ${directoryCity===item.name?"selected":""}`} onClick={()=>{setDirectoryCity(item.name);setPage(0);}}>{item.name}<small>{fmtNumber(item.count)}개</small></button>)}
                    </div>
                  </div>}
                  <div className="directory-filter-bar">
                    <label className="directory-filter-field directory-search-field"><span>농협 찾기</span><input className="input" type="search" placeholder="농협명 또는 기관코드" value={q} onChange={(e)=>{setQ(e.target.value);setPage(0);}}/></label>
                    <label className="directory-filter-field"><span>정렬</span><select value={sortBy} onChange={(e)=>{setSortBy(e.target.value as SortKey);setPage(0);}}><option value="assets">자산 규모순</option><option value="netIncome">순이익순</option><option value="name">이름순</option><option value="npl">고정이하여신비율순</option><option value="ldr">예대율순</option><option value="liabilityRatio">부채비율순</option></select></label>
                    <button className="btn btn-ghost directory-reset" onClick={()=>{setDirectoryRegion("ALL");setDirectoryCity("");setQ("");setQuickFilter("ALL");setSortBy("assets");setPage(0);}}>전체 초기화</button>
                  </div>
                  <div className="directory-list-heading"><strong>{directoryRegion==="ALL"?"전국":directoryRegion}{directoryCity?" · "+directoryCity:""} 농협 목록</strong><span>농협을 선택하면 상세 재무정보가 열립니다.</span></div>
                  <div className="directory-institution-grid">
                    {directoryPaged.map((row)=><button type="button" className="directory-institution" key={row.finance_cd} onClick={()=>openDetail(row.finance_cd)}><span className="directory-institution-mark">NH</span><span className="directory-institution-copy"><strong>{row.finance_nm}</strong><small>{[normalizeRegion(row.region_name,row.city_name),row.city_name].filter(Boolean).join(" · ")} · 기관코드 {row.finance_cd}</small></span><span className="directory-institution-arrow">›</span></button>)}
                    {directoryPaged.length===0 && <div className="empty">조건에 맞는 농협이 없습니다.</div>}
                  </div>
                  {directoryTotalPages>1 && <div className="pagination"><button className="btn btn-ghost" disabled={directorySafePage===0} onClick={()=>setPage(p=>Math.max(0,p-1))}>이전</button><span className="page-info">{fmtNumber(directorySafePage+1)} / {fmtNumber(directoryTotalPages)}</span><button className="btn btn-ghost" disabled={directorySafePage>=directoryTotalPages-1} onClick={()=>setPage(p=>Math.min(directoryTotalPages-1,p+1))}>다음</button></div>}
                </div>
              </section>
            )}

            {tab === "ranking" && (
              <section className="ranking-page fade-up">
                <div className="panel ranking-panel">
                  <div className="panel-head"><div><span className="eyebrow-dark">NATIONAL LEAGUE TABLE</span><h2>전국 농협 순위</h2><p>최신 확보 재무지표 기준. 지표별 순위는 해당 값이 확인되는 조합만 대상으로 산출합니다.</p></div><span className="method-tag">TOP 100</span></div>
                  <div className="ranking-metric-tabs">
                    <button className={rankingMetric==="assets"?"active":""} onClick={()=>setRankingMetric("assets")}>총자산</button>
                    <button className={rankingMetric==="netIncome"?"active":""} onClick={()=>setRankingMetric("netIncome")}>당기순이익</button>
                    <button className={rankingMetric==="roa"?"active":""} onClick={()=>setRankingMetric("roa")}>ROA</button>
                    <button className={rankingMetric==="roe"?"active":""} onClick={()=>setRankingMetric("roe")}>ROE</button>
                    <button className={rankingMetric==="npl"?"active":""} onClick={()=>setRankingMetric("npl")}>고정이하여신비율</button>
                  </div>
                  <div className="ranking-note">{rankingMetric==="npl"?"고정이하여신비율은 낮을수록 상위입니다.":"수치가 높을수록 상위입니다."} 동률은 동일한 값이어도 표시 순번으로 구분합니다.</div>
                  <div className="ranking-table-wrap"><table className="insight-table ranking-table"><thead><tr><th>순위</th><th>농협명</th><th>지역</th><th className="num">{rankingMetric==="assets"?"총자산":rankingMetric==="netIncome"?"당기순이익":rankingMetric==="roa"?"ROA":rankingMetric==="roe"?"ROE":"고정이하여신비율"}</th></tr></thead><tbody>
                    {rankingRows.map((item,index)=><tr key={item.row.finance_cd} onClick={()=>openDetail(item.row.finance_cd)}><td><span className={`ranking-rank ${index<3?"top-three":""}`}>{index+1}</span></td><td><strong>{item.row.finance_nm}</strong></td><td>{[normalizeRegion(item.row.region_name,item.row.city_name),item.row.city_name].filter(Boolean).join(" · ")||"—"}</td><td className="num"><strong>{rankingMetric==="assets"||rankingMetric==="netIncome"?fmtKrw(item.value):fmtPercent(item.value,2)}</strong></td></tr>)}
                  </tbody></table></div>
                </div>
              </section>
            )}

            <footer className="dash-footer">
              <span>NH INSIGHT · 지역농협 금융정보</span>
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
            {compareRows.length === 1 && <span className="compare-hint">한 개 더 선택하면 비교·합병 시뮬레이션이 가능합니다</span>}
          </div>
          <div className="compare-actions">
            <button className="btn btn-secondary" onClick={() => setCompare(new Set())}>초기화</button>
            <button className="btn btn-primary" disabled={compareRows.length < 2} onClick={() => { setCompareTab("compare"); setShowCompare(true); }}>비교 · 합병</button>
          </div>
        </div>
      )}

      {detailCd && createPortal(
        <div className="overlay detail-overlay fade-in" onClick={() => { setDetailCd(null); setDetail(null); setDetailError(null); }}>
          <div className="sheet slide-left detail-sheet" role="dialog" aria-modal="true" aria-label="농협 상세정보" onClick={(e) => e.stopPropagation()}>
            <div className="detail-sheet-topbar">
              <div className="detail-sheet-heading">
                <div className="detail-sheet-eyebrow">NH INSIGHT · INSTITUTION PROFILE</div>
                <div className="detail-sheet-name">{detail?.institution?.finance_nm || data?.institutions.find((r) => r.finance_cd === detailCd)?.finance_nm || "선택한 농협"}</div>
                <div className="detail-sheet-location">{[detail?.institution?.region_name ?? data?.institutions.find((r) => r.finance_cd === detailCd)?.region_name, detail?.institution?.city_name ?? data?.institutions.find((r) => r.finance_cd === detailCd)?.city_name].filter(Boolean).join(" · ")}</div>
                <div className="detail-sheet-code"><span>기관코드</span><strong>{detailCd}</strong></div>
              </div>
              <button className="detail-sheet-close" aria-label="상세정보 닫기" onClick={() => { setDetailCd(null); setDetail(null); setDetailError(null); }}>✕</button>
            </div>
            {detailLoading && <div className="detail-loading"><div className="loader" /></div>}
            {detailError && <div className="error-banner">{detailError}</div>}
            {detail && <DetailContent detail={detail} peerContext={peerContext} />}
          </div>
        </div>,
        document.body
      )}

      {showCompare && compareRows.length >= 2 && data && (
        <div className="overlay fade-in" onClick={() => setShowCompare(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <div>
                <div className="sheet-title">조합 비교 및 가상 합병 시뮬레이터</div>
                <div className="sub-tabs" style={{ marginTop: 10 }}>
                  <button className={`sub-tab ${compareTab === "compare" ? "active" : ""}`} onClick={() => setCompareTab("compare")}>직접 비교</button>
                  <button className={`sub-tab ${compareTab === "merger" ? "active" : ""}`} onClick={() => setCompareTab("merger")}>가상 합병(M&A)</button>
                </div>
              </div>
              <button className="icon-btn" onClick={() => setShowCompare(false)}>✕</button>
            </div>
            {compareTab === "compare"
              ? <CompareContent rows={compareRows} />
              : <MergerContent rows={compareRows} allRows={data.institutions} />}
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
            <Tooltip cursor={{ fill: "rgba(22, 93, 255, 0.10)" }} content={({ active, payload }) => {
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
  detail, peerContext,
}: {
  detail: InstitutionDetailResponse;
  peerContext: {
    scope: string;
    assetTop: number | null;
    niTop: number | null;
    roaTop: number | null;
    radar: { metric: string; score: number; avg: number }[];
    peers: DashboardRow[];
  } | null;
}) {
  const { observations } = detail;
  const institution = detail.institution;
  const [histMetric, setHistMetric] = useState<HistMetric>("roa");

  const latestByKey = useMemo(() => {
    const map: Record<string, Observation> = {};
    const termPriority = (term: string) => term === "Y" ? 3 : term === "H" ? 2 : term === "Q" ? 1 : 0;
    for (const o of observations) {
      if (o.value == null) continue;
      const k = `${o.list_no}:${o.account_cd}`;
      const prev = map[k];
      if (!prev || o.base_month > prev.base_month ||
          (o.base_month === prev.base_month && termPriority(o.term) > termPriority(prev.term))) map[k] = o;
    }
    return map;
  }, [observations]);

  const assets = latestByKey["SQ003:A"]?.value ?? null;
  const liab = latestByKey["SQ004:A4"]?.value ?? null;
  const equity = latestByKey["SQ004:AA"]?.value ?? null;
  const netIncome = latestByKey["SQ005:A"]?.value ?? null;
  const roa = latestByKey["SQ008:C"]?.value ?? (assets && netIncome != null ? (netIncome / assets) * 100 : null);
  const roe = latestByKey["SQ008:D"]?.value ?? (equity && netIncome != null ? (netIncome / equity) * 100 : null);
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

  // 실제 관측치가 존재하는 기준월만 표시한다. 없는 분기는 보간하거나 생성하지 않는다.
  const longTermTs = ts;
  const formatQuarter = (value: string) => {
    const month = Number(value.slice(4, 6));
    const quarter = Math.ceil(month / 3);
    return `${value.slice(0, 4)} ${quarter}Q`;
  };

  /* 시계열 변화 기여도 (기초 -> 기말) */
  const deltas = useMemo(() => {
    if (ts.length < 2) return null;
    const first = ts[0];
    const last = ts[ts.length - 1];
    return {
      from: formatMonth(String(first.month)),
      to: formatMonth(String(last.month)),
      assets: (last.assets ?? 0) - (first.assets ?? 0),
      liab: (last.liab ?? 0) - (first.liab ?? 0),
      equity: (last.equity ?? 0) - (first.equity ?? 0),
    };
  }, [ts]);

  /* 분포 히스토그램 + 현재 조합 위치 */
  const histogram = useMemo(() => {
    if (!peerContext) return null;
    const key = histMetric === "roa" ? "SQ008:C" : histMetric === "ldr" ? "SQ009:C" : "SQ007:C";
    const target = histMetric === "roa" ? roa : histMetric === "ldr" ? ldr : npl;
    const vals = peerContext.peers.map((p) => valueOf(p, key)).filter((v): v is number => v != null && Number.isFinite(v));
    if (!vals.length) return null;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const bins = 10;
    const step = (max - min) / bins || 1;
    const buckets = Array.from({ length: bins }, (_, i) => {
      const start = min + i * step;
      const end = start + step;
      const label = `${start.toFixed(1)}`;
      const count = vals.filter((v) => (i === bins - 1 ? v >= start && v <= end : v >= start && v < end)).length;
      const hasTarget = target != null && (i === bins - 1 ? target >= start && target <= end : target >= start && target < end);
      return { label, count, hasTarget };
    });
    return { buckets, target };
  }, [peerContext, histMetric, roa, ldr, npl]);



  return (
    <div className="detail-body">
      {peerContext && (
        <div className="peer-banner">
          <div className="peer-title">{peerContext.scope} 상대평가</div>
          <div className="peer-chips">
            {peerContext.assetTop != null && <span className="peer-chip">자산 <strong>상위 {peerContext.assetTop}%</strong></span>}
            {peerContext.niTop != null && <span className="peer-chip">순이익 <strong>상위 {peerContext.niTop}%</strong></span>}
            {peerContext.roaTop != null && <span className="peer-chip">ROA <strong>상위 {peerContext.roaTop}%</strong></span>}
          </div>
        </div>
      )}

      <div className="detail-institution-meta">
        <div className="detail-institution-name">{institution.finance_nm}</div>
        <div>{institution.address || [institution.region_name, institution.city_name].filter(Boolean).join(" ") || "본점 주소 미등록"}</div>
        <div className="detail-institution-code">기관코드 {institution.finance_cd} · 기준월 {latestByKey["SQ003:A"]?.base_month ? formatMonth(latestByKey["SQ003:A"].base_month) : "자료 없음"}</div>
      </div>
      <div className="detail-kpis">
        <KPI label="자산총계" value={fmtKrw(assets)} />
        <KPI label="부채총계" value={fmtKrw(liab)} />
        <KPI label="자본총계" value={fmtKrw(equity)} />
        <KPI label="당기순이익" value={fmtKrw(netIncome)} negative={(netIncome ?? 0) < 0} />
      </div>
      <div className="detail-kpis detail-ratio-kpis">
        <KPI label="부채비율" value={fmtPercent(liabilityRatio, 2)} />
        <KPI label="ROA" value={fmtPercent(roa, 2)} />
        <KPI label="ROE" value={fmtPercent(roe, 2)} />
        <KPI label="예대율" value={fmtPercent(ldr, 2)} />
        <KPI label="고정이하여신비율(NPL)" value={fmtPercent(npl, 2)} />
      </div>

      {/* 5축 오각형 레이더 차트 */}
      {peerContext && (
        <div className="detail-section">
          <div className="section-title">5대 재무 역량 레이더 (권역 백분위 점수)</div>
          <div className="chart-wrap" style={{ height: 240 }}>
            <ResponsiveContainer width="100%" height={240}>
              <RadarChart data={peerContext.radar}>
                <PolarGrid stroke={SW_SAND} />
                <PolarAngleAxis dataKey="metric" tick={{ fontSize: 11, fill: SW_INK }} />
                <PolarRadiusAxis angle={30} domain={[0, 100]} tick={false} axisLine={false} />
                <Radar name="권역 평균" dataKey="avg" stroke="#A9B7CA" strokeDasharray="4 4" fill="#A9B7CA" fillOpacity={0.08} />
                <Radar name="해당 조합" dataKey="score" stroke="#087F5B" fill="#36A879" fillOpacity={0.34} />
                <Tooltip contentStyle={DARK_TOOLTIP_STYLE} itemStyle={DARK_TOOLTIP_ITEM} labelStyle={DARK_TOOLTIP_LABEL} />
              </RadarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* 분포 히스토그램 + 내 위치 마커 */}
      {histogram && (
        <div className="detail-section">
          <div className="panel-head" style={{ marginBottom: 10 }}>
            <div className="section-title" style={{ marginBottom: 0 }}>권역 분포 내 위치</div>
            <div className="sub-tabs">
              {([["roa", "ROA"], ["ldr", "예대율"], ["npl", "NPL"]] as [HistMetric, string][]).map(([k, lbl]) => (
                <button key={k} className={`sub-tab ${histMetric === k ? "active" : ""}`} onClick={() => setHistMetric(k)}>{lbl}</button>
              ))}
            </div>
          </div>
          <div className="chart-wrap" style={{ height: 180 }}>
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={histogram.buckets} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} width={28} />
                <Tooltip contentStyle={DARK_TOOLTIP_STYLE} itemStyle={DARK_TOOLTIP_ITEM} labelStyle={DARK_TOOLTIP_LABEL} formatter={(v: any) => [`${v}개 조합`, "분포"]} />
                <Bar dataKey="count" radius={[3, 3, 0, 0]}>
                  {histogram.buckets.map((b, i) => <Cell key={i} fill={b.hasTarget ? "#087F5B" : "#DCE6F3"} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* 시계열 증감 기여도 */}
      {deltas && (
        <div className="detail-section">
          <div className="section-title">재무상태 증감 ({deltas.from} → {deltas.to})</div>
          <div className="delta-grid">
            <div className="delta-card"><span>자산 증감</span><strong className={deltas.assets >= 0 ? "up" : "down"}>{deltas.assets >= 0 ? "+" : ""}{fmtKrw(deltas.assets)}</strong></div>
            <div className="delta-card"><span>부채 증감</span><strong className={deltas.liab <= 0 ? "up" : "down"}>{deltas.liab >= 0 ? "+" : ""}{fmtKrw(deltas.liab)}</strong></div>
            <div className="delta-card"><span>자본 증감</span><strong className={deltas.equity >= 0 ? "up" : "down"}>{deltas.equity >= 0 ? "+" : ""}{fmtKrw(deltas.equity)}</strong></div>
          </div>
        </div>
      )}

      {longTermTs.length > 0 && (
        <>
          <div className="detail-section">
            <div className="history-chart-heading"><div className="section-title">자산 · 부채 · 자본 분기별 추이</div><span className="history-period-note">실제 공시 기준월</span></div>
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={longTermTs} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} vertical={false} />
                  <XAxis dataKey="month" tickFormatter={(v) => formatQuarter(String(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={(v) => fmtShortAxis(Number(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip content={<ChartTooltip />} />
                  <Line type="monotone" dataKey="assets" name="자산" stroke="#087F5B" strokeWidth={2.8} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="liab" name="부채" stroke="#4CBA88" strokeWidth={2.2} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="equity" name="자본" stroke="#A3C96C" strokeWidth={2.2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div className="detail-section">
            <div className="section-title">당기순이익 분기별 추이</div>
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height={190}>
                <BarChart data={longTermTs} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={SW_SAND} vertical={false} />
                  <XAxis dataKey="month" tickFormatter={(v) => formatQuarter(String(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={(v) => fmtShortAxis(Number(v))} tick={{ fontSize: 11, fill: SW_INK_SOFT }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="netIncome" name="당기순이익" fill="#087F5B" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      )}


    </div>
  );
}

function MergerContent({ rows, allRows }: { rows: DashboardRow[]; allRows: DashboardRow[] }) {
  const [historyByCode, setHistoryByCode] = useState<Record<string, Observation[]>>({});
  const [historyLoading, setHistoryLoading] = useState(false);
  const [synergyEok, setSynergyEok] = useState(20);
  const [integrationEok, setIntegrationEok] = useState(15);
  const [impairmentPct, setImpairmentPct] = useState(0);
  const rowKey = rows.map((r) => r.finance_cd).join("|");

  useEffect(() => {
    let cancelled = false;
    setHistoryLoading(true);
    setHistoryByCode({});
    Promise.all(rows.map(async (row) => {
      try {
        const params = new URLSearchParams({ kind: "observations", financeCd: row.finance_cd, listNo: "SQ005", accountCd: "A", limit: "2000" });
        const response = await fetch("/api/db?" + params.toString(), { cache: "no-store" });
        if (!response.ok) return [row.finance_cd, [] as Observation[]] as const;
        const json = await response.json();
        return [row.finance_cd, Array.isArray(json.observations) ? json.observations as Observation[] : []] as const;
      } catch {
        return [row.finance_cd, [] as Observation[]] as const;
      }
    })).then((items) => {
      if (cancelled) return;
      const next: Record<string, Observation[]> = {};
      items.forEach(([code, observations]) => { next[code] = observations; });
      setHistoryByCode(next);
    }).finally(() => { if (!cancelled) setHistoryLoading(false); });
    return () => { cancelled = true; };
  }, [rowKey]);

  const sumAssets = rows.reduce((s, r) => s + (valueOf(r, "SQ003:A") ?? 0), 0);
  const sumLiab = rows.reduce((s, r) => s + (valueOf(r, "SQ004:A4") ?? 0), 0);
  const sumEq = rows.reduce((s, r) => s + (valueOf(r, "SQ004:AA") ?? 0), 0);
  const sumNi = rows.reduce((s, r) => s + (valueOf(r, "SQ005:A") ?? 0), 0);
  const sumNpl = rows.reduce((s, r) => s + (valueOf(r, "SQ007:C") ?? 0), 0);
  const nplCount = rows.filter((r) => valueOf(r, "SQ007:C") != null).length;
  const mergedDebtRatio = sumEq > 0 ? (sumLiab / sumEq) * 100 : 0;
  const mergedRoa = sumAssets > 0 ? (sumNi / sumAssets) * 100 : 0;
  const mergedRoe = sumEq > 0 ? (sumNi / sumEq) * 100 : 0;
  const avgNpl = nplCount > 0 ? sumNpl / nplCount : null;
  const writeDown = sumEq * Math.max(0, impairmentPct) / 100;
  const proFormaAssets = sumAssets - writeDown;
  const proFormaEquity = sumEq - writeDown;
  const synergyWon = Math.max(0, synergyEok) * 100_000_000;
  const integrationWon = Math.max(0, integrationEok) * 100_000_000;

  const historicalSeries = useMemo(() => {
    const byYear = new Map<number, { netIncome: number; count: number }>();
    rows.forEach((row) => {
      const observations = historyByCode[row.finance_cd] ?? [];
      const annual = new Map<number, Observation[]>();
      observations.filter((o) => o.value != null && o.list_no === "SQ005" && o.account_cd === "A" && /^\d{6}$/.test(o.base_month) && o.base_month.endsWith("12")).forEach((o) => {
        const year = Number(o.base_month.slice(0, 4));
        const list = annual.get(year) ?? [];
        list.push(o);
        annual.set(year, list);
      });
      annual.forEach((items, year) => {
        const selected = items.sort((a,b)=>a.base_month.localeCompare(b.base_month))[items.length - 1];
        if (selected?.value == null) return;
        const current = byYear.get(year) ?? { netIncome: 0, count: 0 };
        current.netIncome += selected.value;
        current.count += 1;
        byYear.set(year, current);
      });
    });
    return [...byYear.entries()]
      .filter(([, value]) => value.count === rows.length)
      .map(([year, value]) => ({ year, netIncome: value.netIncome }))
      .sort((a,b)=>a.year-b.year)
      .slice(-6);
  }, [rows, historyByCode]);

  const historicalGrowth = useMemo(() => {
    if (historicalSeries.length < 2) return 0;
    const first = historicalSeries[0];
    const last = historicalSeries[historicalSeries.length - 1];
    const years = last.year - first.year;
    if (years <= 0 || first.netIncome <= 0 || last.netIncome <= 0) return 0;
    const cagr = Math.pow(last.netIncome / first.netIncome, 1 / years) - 1;
    return Math.max(-0.10, Math.min(0.15, cagr));
  }, [historicalSeries]);

  const forecasts = [1,2,3].map((year) => {
    const base = sumNi * Math.pow(1 + historicalGrowth, year);
    const ramp = year === 1 ? 0.5 : year === 2 ? 0.8 : 1;
    const netIncome = base + synergyWon * ramp - (year === 1 ? integrationWon : 0);
    return { year, base, synergy: synergyWon * ramp, integration: year === 1 ? integrationWon : 0, netIncome };
  });

  const forwardNi = forecasts[2]?.netIncome ?? sumNi;
  const valuation = [
    { name: "보수", ke: 0.11, g: 0, value: forwardNi > 0 ? forwardNi / 0.11 / Math.pow(1.11, 3) : null },
    { name: "기준", ke: 0.10, g: 0.01, value: forwardNi > 0 ? forwardNi * 1.01 / 0.09 / Math.pow(1.10, 3) : null },
    { name: "낙관", ke: 0.09, g: 0.02, value: forwardNi > 0 ? forwardNi * 1.02 / 0.07 / Math.pow(1.09, 3) : null },
  ];

  const sortedAssets = [...allRows].sort((a, b) => (valueOf(b, "SQ003:A") ?? 0) - (valueOf(a, "SQ003:A") ?? 0));
  const mergedRank = sortedAssets.filter((r) => (valueOf(r, "SQ003:A") ?? 0) > sumAssets).length + 1;

  return (
    <div className="detail-body merger-model">
      <div className="merger-rank-box">
        <div>
          <div style={{ fontSize: 12, color: SW_INK_SOFT }}>합병 대상 ({rows.map((r) => r.finance_nm).join(" + ")})</div>
          <div style={{ fontSize: 13, marginTop: 4 }}>단순 합산 기준 전국 자산 규모 순위</div>
        </div>
        <strong>전국 {mergedRank}위 / {allRows.length}개</strong>
      </div>

      <section className="merger-model-section">
        <div className="merger-section-title"><div><strong>01. 합병 후 재무상태표</strong><span>기존 재무 데이터 기준 · 단순 합산 후 실사 조정</span></div></div>
        <div className="detail-kpis">
          <KPI label="합산 자산" value={fmtKrw(sumAssets)} />
          <KPI label="합산 부채" value={fmtKrw(sumLiab)} />
          <KPI label="합산 자본" value={fmtKrw(sumEq)} />
          <KPI label="당기순이익" value={fmtKrw(sumNi)} negative={sumNi < 0} />
          <KPI label="합산 ROA" value={fmtPercent(mergedRoa, 2)} />
          <KPI label="합산 ROE" value={fmtPercent(mergedRoe, 2)} />
          <KPI label="NPL 단순평균" value={fmtPercent(avgNpl, 2)} />
        </div>
        <div className="merger-balance-table">
          <div><span>자산총계</span><strong>{fmtKrw(sumAssets)}</strong><small>각 조합 자산 합계</small></div>
          <div><span>부채총계</span><strong>{fmtKrw(sumLiab)}</strong><small>예수금·차입금·기타부채 등 승계</small></div>
          <div><span>자본총계</span><strong>{fmtKrw(sumEq)}</strong><small>출자금·잉여금 등 합산 기준</small></div>
          <div><span>부채비율</span><strong>{fmtPercent(mergedDebtRatio)}</strong><small>합산 부채 ÷ 합산 자본</small></div>
        </div>
        <p className="merger-footnote">합병 직후 단순 합산값은 회계상 최종 확정 재무제표가 아닙니다. 상호 계정·내부거래 제거, 자산건전성 재분류, 추가 충당금, 미수수익·미지급비용, 우발채무 및 세무 검토 후 조정해야 합니다.</p>
      </section>

      <section className="merger-model-section">
        <div className="merger-section-title"><div><strong>02. 조합별 인수 실사 포인트</strong><span>고정이하여신·수익성 기준으로 승계 전 확인</span></div></div>
        <div className="merger-forecast-table-wrap">
          <table className="merger-forecast-table"><thead><tr><th>조합</th><th>자산총계</th><th>당기순이익</th><th>ROA</th><th>NPL 비율</th></tr></thead><tbody>
            {rows.map((r)=><tr key={r.finance_cd}><td>{r.finance_nm}</td><td>{fmtKrw(valueOf(r,"SQ003:A"))}</td><td className={(valueOf(r,"SQ005:A")??0)<0?"negative":""}>{fmtKrw(valueOf(r,"SQ005:A"))}</td><td>{fmtPercent(valueOf(r,"SQ008:C"),2)}</td><td>{fmtPercent(valueOf(r,"SQ007:C"),2)}</td></tr>)}
          </tbody></table>
        </div>
        <p className="merger-footnote">NPL은 대출잔액 가중치를 확보하지 못해 단순평균으로만 표시합니다. 실제 추가 충당금은 채무자별 연체·담보·회수가능액과 자산건전성 분류를 재검토해 산정해야 합니다.</p>
      </section>

      <section className="merger-model-section">
        <div className="merger-section-title"><div><strong>03. 과거 실적 연결</strong><span>선택한 각 농협의 과거 재무 관측치를 불러와 합산</span></div><span className="merger-data-state">{historyLoading ? "과거 데이터 조회 중" : historicalSeries.length ? "과거 데이터 연결" : "과거 데이터 미확보"}</span></div>
        {historicalSeries.length ? (
          <>
            <div className="merger-history-chart">
              {historicalSeries.map((point) => {
                const max = Math.max(...historicalSeries.map((x)=>Math.abs(x.netIncome)), 1);
                const width = Math.max(3, Math.abs(point.netIncome) / max * 100);
                return <div className="merger-history-row" key={point.year}><span>{point.year}</span><div className="merger-history-track"><i style={{width: width + "%", background: point.netIncome < 0 ? "#d96b63" : "linear-gradient(90deg,#08794f,#287fa5)"}} /></div><strong className={point.netIncome < 0 ? "negative" : ""}>{fmtKrw(point.netIncome)}</strong></div>;
              })}
            </div>
            <p className="merger-footnote">양 조합(또는 선택 조합) 모두에서 연도별 결산 관측치가 확인되는 연도만 표시합니다. 연말(12월) 결산 관측치만 사용합니다. 반기 누적 실적과 연간 실적이 혼합되는 것을 막기 위해 12월 값이 없는 연도는 제외합니다.</p>
          </>
        ) : <div className="merger-empty-state">{historyLoading ? "각 조합의 재무 이력을 불러오고 있습니다." : "선택한 조합들의 공통 연도별 당기순이익 이력이 없어 현재 실적을 기준으로 전망합니다."}</div>}
      </section>

      <section className="merger-model-section">
        <div className="merger-section-title"><div><strong>04. 통합 시너지 및 실사 조정</strong><span>아래 가정을 바꾸면 포워드 실적과 가치가 즉시 재계산됩니다.</span></div></div>
        <div className="merger-assumption-grid">
          <label><span>연간 정상화 순이익 개선액</span><div><input type="number" min="0" step="1" value={synergyEok} onChange={(e)=>setSynergyEok(Math.max(0,Number(e.target.value)||0))}/><b>억원</b></div><small>중복 인력·점포·전산·조달비용 절감 등 순효과 가정</small></label>
          <label><span>일회성 통합 비용</span><div><input type="number" min="0" step="1" value={integrationEok} onChange={(e)=>setIntegrationEok(Math.max(0,Number(e.target.value)||0))}/><b>억원</b></div><small>전산 전환·조직 통합·점포 조정 등 1년 차 비용</small></label>
          <label><span>실사 후 자본 조정률</span><div><input type="number" min="0" max="30" step="0.5" value={impairmentPct} onChange={(e)=>setImpairmentPct(Math.min(30,Math.max(0,Number(e.target.value)||0)))}/><b>%</b></div><small>추가 대손충당금·자산손상 등 자본 대비 가정</small></label>
        </div>
        <div className="merger-adjustment-result">
          <div><span>실사 조정액</span><strong>{fmtKrw(writeDown)}</strong></div>
          <div><span>조정 후 자산</span><strong>{fmtKrw(proFormaAssets)}</strong></div>
          <div><span>조정 후 자본</span><strong>{fmtKrw(proFormaEquity)}</strong></div>
          <div><span>조정 후 부채비율</span><strong>{fmtPercent(proFormaEquity > 0 ? sumLiab / proFormaEquity * 100 : null)}</strong></div>
        </div>
      </section>

      <section className="merger-model-section">
        <div className="merger-section-title"><div><strong>05. 3개년 포워드 실적</strong><span>과거 성장률을 제한적으로 반영하고 시너지 실현률을 단계 적용</span></div><span className="merger-data-state">성장률 {fmtPercent(historicalGrowth * 100, 1)}</span></div>
        <div className="merger-forecast-table-wrap">
          <table className="merger-forecast-table"><thead><tr><th>구분</th><th>1년 차</th><th>2년 차</th><th>3년 차</th></tr></thead><tbody>
            <tr><td>기존 사업 추정 순이익</td>{forecasts.map((x)=><td key={x.year}>{fmtKrw(x.base)}</td>)}</tr>
            <tr><td>시너지 반영액</td>{forecasts.map((x)=><td key={x.year}>{fmtKrw(x.synergy)}</td>)}</tr>
            <tr><td>일회성 통합 비용</td>{forecasts.map((x)=><td key={x.year}>{x.integration ? "-" + fmtKrw(x.integration) : "—"}</td>)}</tr>
            <tr className="total"><td>포워드 당기순이익</td>{forecasts.map((x)=><td key={x.year} className={x.netIncome < 0 ? "negative" : ""}>{fmtKrw(x.netIncome)}</td>)}</tr>
          </tbody></table>
        </div>
        <p className="merger-footnote">역사적 CAGR은 양 끝 연도 순이익이 모두 양수일 때만 사용하며 -10~+15%로 제한합니다. 그 외에는 성장률 0%를 적용합니다. 시너지 실현률은 1년 차 50%, 2년 차 80%, 3년 차 100%로 가정합니다.</p>
      </section>

      <section className="merger-model-section">
        <div className="merger-section-title"><div><strong>06. 포워드 밸류에이션</strong><span>비상장 협동조합의 시장가격이 아닌 3년 차 지속가능 잉여의 현재가치</span></div></div>
        <div className="merger-valuation-grid">
          {valuation.map((v) => <div className="merger-valuation-card" key={v.name}><span>{v.name} 시나리오</span><strong>{v.value == null ? "산출 불가" : fmtKrw(v.value)}</strong><small>자본비용 {fmtPercent(v.ke*100,1)} · 영구성장률 {fmtPercent(v.g*100,1)}</small></div>)}
        </div>
        <div className="merger-adjustment-result">
          <div><span>기준 시나리오 참고가치</span><strong>{valuation[1].value == null ? "산출 불가" : fmtKrw(valuation[1].value)}</strong></div>
          <div><span>조정 후 자본</span><strong>{fmtKrw(proFormaEquity)}</strong></div>
          <div><span>참고 P/B</span><strong>{valuation[1].value == null || proFormaEquity <= 0 ? "—" : (valuation[1].value/proFormaEquity).toFixed(2)+"배"}</strong></div>
          <div><span>3년 차 순이익</span><strong>{fmtKrw(forwardNi)}</strong></div>
        </div>
        <p className="merger-footnote">참고가치는 3년 차 순이익을 기준으로 3년 차 순이익에 Gordon 성장모형(순이익 × (1+g) ÷ (자본비용−g))을 적용한 뒤 3년간 자본비용으로 할인한 경제적 가치 프록시입니다. 지역농협은 상장주식이 아니므로 실제 거래가격·주주가치·공정가치로 해석하면 안 됩니다. 조합원 출자금, 적립금의 법적 성격과 배당 제한, 정책지원 및 자본규제를 별도 반영하지 않은 참고 분석입니다.</p>
      </section>

      <section className="merger-model-section">
        <div className="merger-section-title"><div><strong>07. 법률·실사 체크리스트</strong><span>실제 합병 추진 시 반드시 확인할 사항</span></div></div>
        <div className="merger-legal-grid">
          <div><b>합병계약·총회</b><span>농협법 제75조·제35조에 따라 합병계약서 작성 및 각 조합 총회 의결</span></div>
          <div><b>채권자 보호</b><span>제80조가 제72·73조를 준용하므로 의결일부터 2주 이내 1개월 이상 이의제출 공고 및 알고 있는 채권자에 대한 개별 최고, 이의 채권 변제 또는 상당한 담보 제공</span></div>
          <div><b>인가·등기</b><span>농림축산식품부장관 인가 후 제95조에 따라 2주 이내 변경·해산 또는 설립등기</span></div>
          <div><b>포괄 승계</b><span>제79조에 따라 소멸 조합의 자산·부채·계약상 권리·의무 승계. 예금·대출 원장 및 담보·보증·소송·근로관계 확인</span></div>
          <div><b>자산 실사</b><span>대출채권 등급 재분류, 추가 충당금, 담보가치, 연체·고정이하여신, 우발채무 및 소송 검토</span></div>
          <div><b>합병 지원</b><span>농협법 제76조에 따라 국가·중앙회가 필요하다고 인정하면 예산 범위에서 합병자금 지원 가능. 구조개선법상 부실조합 합병은 별도 지원·손실분담 심사</span></div>
          <div><b>사업·조직 통합</b><span>점포·인력·전산·브랜드·조합원 출자·정관·사업구역·중앙회 및 상호금융 관련 신고·승인 검토</span></div>
        </div>
        <p className="merger-footnote">부실조합 구조개선 절차가 적용되는 경우에는 「농협구조개선법」상 별도 자금지원·실사·손실분담 원칙이 적용될 수 있습니다. 본 화면은 법률 검토를 대체하지 않으며 실제 인가·회계처리 전에는 최신 정관, 감독규정 및 농협회계규정 확인이 필요합니다.</p>
      </section>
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
