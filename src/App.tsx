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

type SortKey = "assets" | "liabilityRatio" | "netIncome" | "name";
type ViewTab = "overview" | "directory";

const PAGE_SIZE = 30;

/* Coinbase Design System Palette */
const CB_BLUE = "#0052FF";
const CB_BLUE_DIM = "#2A3548";
const CB_UP = "#05B169";
const CB_DOWN = "#CF202F";
const COMPARE_COLORS = [CB_BLUE, CB_UP, CB_DOWN];

/**
 * 원본 DB 값의 1단위가 실제 몇 '원'인지 지정합니다.
 * - 원본이 '천원' 단위면: 1000 (기존 코드 assets / 100000 = 억원 기준)
 * - 원본이 '백만원' 단위면: 1000000
 * - 원본이 '원' 단위면: 1
 */
const UNIT_TO_WON = 1000;

function toWon(v: number | null | undefined): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  return v * UNIT_TO_WON;
}

function toEok(v: number | null | undefined): number {
  const won = toWon(v);
  return won == null ? 0 : won / 100_000_000;
}

/* 숫자 천 단위 쉼표 보장 포맷터 */
function fmtNumber(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("ko-KR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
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

function fmtEok(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${fmtNumber(toEok(v), digits)}억`;
}

function fmtShortAxis(v: number): string {
  const won = toWon(v);
  if (won == null) return "0";
  const abs = Math.abs(won);
  const sign = won < 0 ? "-" : "";
  if (abs >= 1_000_000_000_000) return `${sign}${fmtNumber(abs / 1_000_000_000_000, 1)}조`;
  if (abs >= 100_000_000) return `${sign}${fmtNumber(abs / 100_000_000, 0)}억`;
  return `${sign}${fmtNumber(abs, 0)}`;
}

export default function App() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<ViewTab>("overview");
  const [region, setRegion] = useState("ALL");
  const [q, setQ] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("assets");
  const [page, setPage] = useState(0);

  const [compare, setCompare] = useState<Set<string>>(new Set());
  const [showCompare, setShowCompare] = useState(false);

  const [detailCd, setDetailCd] = useState<string | null>(null);
  const [detail, setDetail] = useState<InstitutionDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    fetch("/api/dashboard")
      .then((r) => r.json())
      .then((j: DashboardResponse) => {
        if (j.institutions) setData(j);
        else setError(JSON.stringify(j));
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  const regions = useMemo(() => {
    if (!data) return [];
    const s = new Set<string>();
    data.institutions.forEach((r) => r.region_name && s.add(r.region_name));
    return Array.from(s).sort();
  }, [data]);

  const filtered = useMemo(() => {
    if (!data) return [];
    let rows = data.institutions;
    if (region !== "ALL") rows = rows.filter((r) => r.region_name === region);
    if (q.trim()) {
      const n = q.trim();
      rows = rows.filter((r) => r.finance_nm.includes(n) || r.finance_cd.includes(n));
    }
    return [...rows].sort((a, b) => {
      if (sortBy === "name") return a.finance_nm.localeCompare(b.finance_nm, "ko");
      if (sortBy === "assets") return (valueOf(b, "SQ003:A") ?? 0) - (valueOf(a, "SQ003:A") ?? 0);
      if (sortBy === "netIncome") return (valueOf(b, "SQ005:A") ?? 0) - (valueOf(a, "SQ005:A") ?? 0);
      return (calcLiabilityRatio(b) ?? 0) - (calcLiabilityRatio(a) ?? 0);
    });
  }, [data, region, q, sortBy]);

  useEffect(() => { setPage(0); }, [region, q, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const paged = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const activeRows = useMemo(() => {
    if (!data) return [];
    return region === "ALL" ? data.institutions : data.institutions.filter((r) => r.region_name === region);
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
    return {
      count: rows.length,
      assets,
      liab,
      eq,
      liabilityRatio: eq ? (liab / eq) * 100 : 0,
      netIncome: ni,
      avgRoa,
    };
  }, [data, activeRows]);

  const regionStats = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, { name: string; count: number; assets: number; liab: number; eq: number; netIncome: number }>();
    for (const row of data.institutions) {
      const name = row.region_name || "지역 미분류";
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

  /* 자산 규모 세그먼트별 집계 (원화 기준) */
  const tierStats = useMemo(() => {
    const tiers = [
      { label: "초대형 (1조+)", minEok: 10_000, maxEok: Infinity, assets: 0, count: 0, ni: 0 },
      { label: "대형 (5천억+)", minEok: 5_000, maxEok: 10_000, assets: 0, count: 0, ni: 0 },
      { label: "중형 (2천억+)", minEok: 2_000, maxEok: 5_000, assets: 0, count: 0, ni: 0 },
      { label: "소형 (2천억 미만)", minEok: -Infinity, maxEok: 2_000, assets: 0, count: 0, ni: 0 },
    ];
    for (const r of activeRows) {
      const a = valueOf(r, "SQ003:A") ?? 0;
      const aEok = toEok(a);
      const ni = valueOf(r, "SQ005:A") ?? 0;
      const t = tiers.find((x) => aEok >= x.minEok && aEok < x.maxEok) ?? tiers[3];
      t.assets += a;
      t.ni += ni;
      t.count += 1;
    }
    return tiers.map((t) => ({
      name: t.label.split(" ")[0],
      fullLabel: t.label,
      assetsEok: toEok(t.assets),
      count: t.count,
      niEok: toEok(t.ni),
    }));
  }, [activeRows]);

  /* 당기순이익 Top 5 조합 */
  const topProfitRows = useMemo(() => {
    return [...activeRows]
      .sort((a, b) => (valueOf(b, "SQ005:A") ?? 0) - (valueOf(a, "SQ005:A") ?? 0))
      .slice(0, 5)
      .map((r) => ({
        cd: r.finance_cd,
        name: r.finance_nm,
        region: r.region_name || "—",
        ni: valueOf(r, "SQ005:A") ?? 0,
        assets: valueOf(r, "SQ003:A") ?? 0,
      }));
  }, [activeRows]);

  /* 재무구조 비교 */
  const structureStats = useMemo(() => {
    if (!summary) return [];
    return [
      { name: "자산총계", value: toEok(summary.assets), raw: summary.assets },
      { name: "부채총계", value: toEok(summary.liab), raw: summary.liab },
      { name: "자본총계", value: toEok(summary.eq), raw: summary.eq },
    ];
  }, [summary]);

  /* 미니 스파크바용 데이터 */
  const sparkData = useMemo(() => {
    const base = regionStats.slice(0, 12);
    return {
      count: base.map((x) => ({ v: x.count })),
      assets: base.map((x) => ({ v: x.assets })),
      liabRatio: base.map((x) => ({ v: x.eq ? (x.liab / x.eq) * 100 : 0 })),
      ni: base.map((x) => ({ v: Math.max(x.netIncome, 0) })),
    };
  }, [regionStats]);

  async function openDetail(cd: string) {
    setDetailCd(cd); setDetail(null); setDetailLoading(true);
    try {
      const res = await fetch(`/api/institution?finance_cd=${cd}`);
      setDetail(await res.json());
    } finally { setDetailLoading(false); }
  }

  function toggleCompare(cd: string) {
    setCompare((prev) => {
      const next = new Set(prev);
      if (next.has(cd)) next.delete(cd);
      else if (next.size < 3) next.add(cd);
      return next;
    });
  }

  const compareRows = data?.institutions.filter((r) => compare.has(r.finance_cd)) ?? [];
  const latestMonth = data?.base_months?.[data.base_months.length - 1] ?? "";
  const maxNi = Math.max(...topProfitRows.map((x) => Math.abs(x.ni)), 1);

  return (
    <div className="app">
      <div className="hero-backdrop" />

      <header className="top-bar">
        <div className="top-bar-inner">
          <div className="meta-status">
            <span className="status-dot" />
            <span>{latestMonth ? `기준월 ${formatMonth(latestMonth)}` : "COOP INSIGHT"}</span>
          </div>

          <div className="segmented-tabs" role="tablist">
            <button
              className={`seg-btn ${tab === "overview" ? "active" : ""}`}
              onClick={() => setTab("overview")}
            >
              전국 현황
            </button>
            <button
              className={`seg-btn ${tab === "directory" ? "active" : ""}`}
              onClick={() => setTab("directory")}
            >
              농협 목록
            </button>
          </div>

          <div className="top-actions">
            {region !== "ALL" && (
              <button className="chip-reset" onClick={() => setRegion("ALL")}>
                {region} ✕
              </button>
            )}
            <span className="top-badge">COOP INSIGHT</span>
          </div>
        </div>
      </header>

      <main className="container">
        <div className="hero-title-row">
          <div>
            <h1>전국 지역농협 금융 대시보드</h1>
            <p className="hero-sub">
              {region === "ALL"
                ? `전국 ${fmtNumber(data?.institutions.length ?? 0)}개 조합의 자산·부채·자본 및 수익성 모니터링`
                : `${region} 권역 ${fmtNumber(activeRows.length)}개 조합 필터 적용 중`}
            </p>
          </div>
        </div>

        {error && <div className="error-banner">데이터를 불러오지 못했어요. {error}</div>}
        {loading && (
          <div className="loading-view">
            <div className="loader" />
            <div className="loading-text">데이터를 불러오고 있어요</div>
          </div>
        )}

        {data && !loading && (
          <>
            {summary && (
              <section className="kpi-grid-4">
                <SparkKpiCard
                  label="대상 농협 수"
                  value={`${fmtNumber(summary.count)}개`}
                  sub={region === "ALL" ? "전국 합산" : `${region} 권역`}
                  accent
                  bars={sparkData.count}
                />
                <SparkKpiCard
                  label="총 자산"
                  value={fmtKrw(summary.assets)}
                  sub={fmtEok(summary.assets)}
                  bars={sparkData.assets}
                />
                <SparkKpiCard
                  label="평균 부채비율"
                  value={fmtPercent(summary.liabilityRatio)}
                  sub="부채 ÷ 자본"
                  bars={sparkData.liabRatio}
                />
                <SparkKpiCard
                  label="당기순이익 합계"
                  value={fmtKrw(summary.netIncome)}
                  sub={summary.avgRoa != null ? `평균 ROA ${fmtPercent(summary.avgRoa, 2)}` : "최신 기준월"}
                  negative={summary.netIncome < 0}
                  bars={sparkData.ni}
                />
              </section>
            )}

            {tab === "overview" && (
              <div className="bento-stack">
                <section className="bento-row-3">
                  {/* 권역별 수익성 히트맵 */}
                  <div className="panel">
                    <div className="panel-head">
                      <div>
                        <h2>권역별 순이익 히트맵</h2>
                        <p>색이 진할수록 순이익 합계가 큼 (클릭 시 필터)</p>
                      </div>
                      <div className="heat-scale">
                        <span>Low</span>
                        <i />
                        <span>High</span>
                      </div>
                    </div>
                    <div className="heatmap-grid">
                      {regionStats.slice(0, 16).map((item) => {
                        const maxRegNi = Math.max(...regionStats.map((x) => Math.max(x.netIncome, 0)), 1);
                        const ratio = Math.max(0, Math.min(1, item.netIncome / maxRegNi));
                        const shortName = item.name.replace(/특별자치도|특별자치시|광역시|특별시|도$/g, "");
                        return (
                          <button
                            key={item.name}
                            className={`heat-cell ${region === item.name ? "active" : ""}`}
                            style={{
                              backgroundColor:
                                item.netIncome < 0
                                  ? "rgba(207, 32, 47, 0.38)"
                                  : `rgba(0, 82, 255, ${0.16 + ratio * 0.80})`,
                            }}
                            onClick={() => setRegion(region === item.name ? "ALL" : item.name)}
                            title={`${item.name} · 순이익 ${fmtEok(item.netIncome)} (${fmtNumber(item.count)}개)`}
                          >
                            <span className="heat-name">{shortName}</span>
                            <span className="heat-val">{fmtKrw(item.netIncome)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 규모별 자산 막대 차트 */}
                  <div className="panel">
                    <div className="panel-head">
                      <div>
                        <h2>규모별 자산 합계</h2>
                        <p>초대형·대형·중형·소형 조합 분포</p>
                      </div>
                      <span className="unit-tag">억원</span>
                    </div>
                    <div className="chart-box">
                      <ResponsiveContainer width="100%" height={230}>
                        <BarChart data={tierStats} margin={{ top: 14, right: 8, left: 0, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                          <XAxis
                            dataKey="name"
                            tick={{ fontSize: 12, fill: "#A8ACB3" }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            tickFormatter={(v) => fmtNumber(Number(v))}
                            tick={{ fontSize: 11, fill: "#7C828A" }}
                            axisLine={false}
                            tickLine={false}
                            width={68}
                          />
                          <Tooltip
                            cursor={{ fill: "rgba(255,255,255,0.04)" }}
                            content={({ active, payload }) => {
                              if (!active || !payload?.length) return null;
                              const d = payload[0].payload;
                              return (
                                <div className="chart-tooltip">
                                  <div className="chart-tooltip-label">{d.fullLabel}</div>
                                  <div className="chart-tooltip-row">
                                    <span className="chart-tooltip-name">자산 합계</span>
                                    <span className="chart-tooltip-value">{fmtNumber(d.assetsEok)}억원</span>
                                  </div>
                                  <div className="chart-tooltip-row">
                                    <span className="chart-tooltip-name">조합 수</span>
                                    <span className="chart-tooltip-value">{fmtNumber(d.count)}개</span>
                                  </div>
                                </div>
                              );
                            }}
                          />
                          <Bar dataKey="assetsEok" radius={[8, 8, 0, 0]} barSize={36}>
                            {tierStats.map((_, i) => (
                              <Cell key={i} fill={i === 0 ? CB_BLUE : i === 1 ? "#1D44A8" : i === 2 ? "#1F2E5C" : "#1E222B"} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* 당기순이익 Top 5 조합 */}
                  <div className="panel">
                    <div className="panel-head">
                      <div>
                        <h2>당기순이익 Top 5</h2>
                        <p>클릭 시 해당 조합 상세 재무제표</p>
                      </div>
                    </div>
                    <div className="rank-list">
                      {topProfitRows.map((row, idx) => (
                        <button key={row.cd} className="rank-item" onClick={() => openDetail(row.cd)}>
                          <div className="rank-top">
                            <span className="rank-num">{idx + 1}</span>
                            <span className="rank-name">{row.name}</span>
                            <span className="rank-val">{fmtKrw(row.ni)}</span>
                          </div>
                          <div className="rank-bar-track">
                            <div
                              className="rank-bar-fill"
                              style={{ width: `${(Math.abs(row.ni) / maxNi) * 100}%` }}
                            />
                          </div>
                          <div className="rank-sub">{row.region} · 자산 {fmtKrw(row.assets)}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <section className="bento-row-3">
                  {/* 전국 분포 지도 */}
                  <div className="panel">
                    <div className="panel-head">
                      <div>
                        <h2>권역별 분포 지도</h2>
                        <p>지역 클릭 시 대시보드 전체 필터</p>
                      </div>
                    </div>
                    <div className="map-split">
                      <div className="korea-map" role="group" aria-label="권역 선택">
                        <div className="map-shape" />
                        {regionStats.map((item, index) => {
                          const positions: Record<string, [number, number]> = {
                            "서울": [46, 22], "서울특별시": [46, 22],
                            "경기": [54, 15], "경기도": [54, 15],
                            "인천": [32, 26], "인천광역시": [32, 26],
                            "강원": [76, 23], "강원도": [76, 23], "강원특별자치도": [76, 23],
                            "충북": [61, 39], "충청북도": [61, 39],
                            "충남": [33, 44], "충청남도": [33, 44],
                            "대전": [50, 49], "대전광역시": [50, 49],
                            "세종": [43, 39], "세종특별자치시": [43, 39],
                            "전북": [38, 62], "전라북도": [38, 62], "전북특별자치도": [38, 62],
                            "광주": [28, 77], "광주광역시": [28, 77],
                            "전남": [42, 85], "전라남도": [42, 85],
                            "경북": [75, 53], "경상북도": [75, 53],
                            "대구": [72, 65], "대구광역시": [72, 65],
                            "경남": [64, 80], "경상남도": [64, 80],
                            "부산": [83, 83], "부산광역시": [83, 83],
                            "울산": [88, 71], "울산광역시": [88, 71],
                            "제주": [22, 95], "제주특별자치도": [22, 95],
                          };
                          const key = Object.keys(positions).find((k) => item.name.includes(k));
                          const [x, y] = key ? positions[key] : [18 + (index % 5) * 16, 18 + Math.floor(index / 5) * 22];
                          return (
                            <button
                              key={item.name}
                              className={`map-point ${region === item.name ? "active" : ""}`}
                              style={{ left: `${x}%`, top: `${y}%` }}
                              onClick={() => setRegion(region === item.name ? "ALL" : item.name)}
                              title={`${item.name} · ${fmtNumber(item.count)}개`}
                            >
                              <span className="map-point-dot" />
                              <span className="map-point-label">
                                {item.name.replace(/특별자치도|특별자치시|광역시|특별시|도$/g, "")}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="top-regions">
                        <div className="top-regions-title">Top 3 권역</div>
                        {regionStats.slice(0, 3).map((item, i) => (
                          <button
                            key={item.name}
                            className={`top-region-card ${region === item.name ? "active" : ""}`}
                            onClick={() => setRegion(region === item.name ? "ALL" : item.name)}
                          >
                            <span className="tr-rank">{i + 1}</span>
                            <div className="tr-info">
                              <strong>{item.name}</strong>
                              <span>{fmtKrw(item.assets)} · {fmtNumber(item.count)}개</span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* 자산 · 부채 · 자본 구조 */}
                  <div className="panel">
                    <div className="panel-head">
                      <div>
                        <h2>자산 · 부채 · 자본 구조</h2>
                        <p>선택 범위 합산 재무상태</p>
                      </div>
                      <span className="unit-tag">억원</span>
                    </div>
                    <div className="chart-box">
                      <ResponsiveContainer width="100%" height={230}>
                        <BarChart data={structureStats} margin={{ top: 14, right: 8, left: 0, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                          <XAxis
                            dataKey="name"
                            tick={{ fontSize: 12, fill: "#A8ACB3" }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            tickFormatter={(v) => fmtNumber(Number(v))}
                            tick={{ fontSize: 11, fill: "#7C828A" }}
                            axisLine={false}
                            tickLine={false}
                            width={68}
                          />
                          <Tooltip
                            cursor={{ fill: "rgba(255,255,255,0.04)" }}
                            formatter={(v: any) => [`${fmtNumber(Number(v))}억원`, "금액"]}
                            contentStyle={{
                              background: "#0A0B0D",
                              border: "1px solid rgba(255,255,255,0.14)",
                              borderRadius: 12,
                              color: "#FFFFFF",
                            }}
                          />
                          <Bar dataKey="value" radius={[8, 8, 0, 0]} barSize={44}>
                            <Cell fill={CB_BLUE} />
                            <Cell fill={CB_DOWN} />
                            <Cell fill={CB_UP} />
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* 권역별 자산 규모 Top 7 가로 막대 */}
                  <div className="panel">
                    <div className="panel-head">
                      <div>
                        <h2>권역별 자산 Top 7</h2>
                        <p>지역 합산 자산총계 기준</p>
                      </div>
                      <span className="unit-tag">억원</span>
                    </div>
                    <div className="chart-box">
                      <ResponsiveContainer width="100%" height={230}>
                        <BarChart
                          data={regionStats.slice(0, 7).map((x) => ({
                            name: x.name.replace(/특별자치도|특별자치시|광역시|특별시|도$/g, ""),
                            assetsEok: toEok(x.assets),
                          }))}
                          layout="vertical"
                          margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
                        >
                          <XAxis
                            type="number"
                            tickFormatter={(v) => fmtNumber(Number(v))}
                            tick={{ fontSize: 10, fill: "#7C828A" }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            type="category"
                            dataKey="name"
                            width={46}
                            tick={{ fontSize: 12, fill: "#FFFFFF" }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <Tooltip
                            cursor={{ fill: "rgba(255,255,255,0.04)" }}
                            formatter={(v: any) => [`${fmtNumber(Number(v))}억원`, "자산"]}
                            contentStyle={{
                              background: "#0A0B0D",
                              border: "1px solid rgba(255,255,255,0.14)",
                              borderRadius: 12,
                              color: "#FFFFFF",
                            }}
                          />
                          <Bar dataKey="assetsEok" fill={CB_BLUE} radius={[0, 6, 6, 0]} barSize={16} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {tab === "directory" && (
              <section className="directory-section">
                <div className="panel filter-bar">
                  <div className="filter-group">
                    <label className="filter-label">지역</label>
                    <select className="select" value={region} onChange={(e) => setRegion(e.target.value)}>
                      <option value="ALL">전체</option>
                      {regions.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                  </div>
                  <div className="filter-group" style={{ flex: 1, minWidth: 200 }}>
                    <label className="filter-label">검색</label>
                    <input
                      className="input"
                      type="search"
                      placeholder="농협 이름 또는 코드"
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                    />
                  </div>
                  <div className="filter-group">
                    <label className="filter-label">정렬</label>
                    <select className="select" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortKey)}>
                      <option value="assets">자산 규모순</option>
                      <option value="liabilityRatio">부채비율순</option>
                      <option value="netIncome">당기순이익순</option>
                      <option value="name">이름순</option>
                    </select>
                  </div>
                  <div className="filter-count">{fmtNumber(filtered.length)}개</div>
                </div>

                <div className="panel table-card">
                  <div className="table-scroll">
                    <table className="table">
                      <thead>
                        <tr>
                          <th style={{ width: 44 }} />
                          <th>농협</th>
                          <th>지역</th>
                          <th className="num">자산총계</th>
                          <th className="num">부채총계</th>
                          <th className="num">자본총계</th>
                          <th className="num">부채비율</th>
                          <th className="num">당기순이익</th>
                        </tr>
                      </thead>
                      <tbody>
                        {paged.map((row) => (
                          <tr key={row.finance_cd} onClick={() => openDetail(row.finance_cd)}>
                            <td onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={compare.has(row.finance_cd)}
                                onChange={() => toggleCompare(row.finance_cd)}
                                aria-label="비교 선택"
                              />
                            </td>
                            <td>
                              <div className="inst-name">{row.finance_nm}</div>
                              <div className="inst-code">{row.finance_cd}</div>
                            </td>
                            <td>{row.region_name || "—"}</td>
                            <td className="num">{fmtKrw(valueOf(row, "SQ003:A"))}</td>
                            <td className="num">{fmtKrw(valueOf(row, "SQ004:A4"))}</td>
                            <td className="num">{fmtKrw(valueOf(row, "SQ004:AA"))}</td>
                            <td className="num">{fmtPercent(calcLiabilityRatio(row))}</td>
                            <td className={`num ${(valueOf(row, "SQ005:A") ?? 0) < 0 ? "neg" : ""}`}>
                              {fmtKrw(valueOf(row, "SQ005:A"))}
                            </td>
                          </tr>
                        ))}
                        {paged.length === 0 && (
                          <tr><td colSpan={8} className="empty-cell">조건에 맞는 농협이 없어요</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {totalPages > 1 && (
                    <div className="pagination">
                      <button className="btn btn-ghost" disabled={safePage === 0}
                        onClick={() => setPage((p) => Math.max(0, p - 1))}>이전</button>
                      <span className="page-info">{fmtNumber(safePage + 1)} / {fmtNumber(totalPages)}</span>
                      <button className="btn btn-ghost" disabled={safePage >= totalPages - 1}
                        onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}>다음</button>
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        )}

        <footer className="dashboard-footer">
          <span>COOP INSIGHT</span>
          <span>전국 지역농협 재무 모니터링</span>
        </footer>
      </main>

      {compare.size > 0 && !showCompare && (
        <div className="compare-bar">
          <div className="compare-chips">
            {compareRows.map((r) => (
              <span key={r.finance_cd} className="compare-chip">{r.finance_nm}</span>
            ))}
            {compareRows.length === 1 && (
              <span className="compare-hint">한 개 더 선택하면 비교할 수 있어요</span>
            )}
          </div>
          <div className="compare-actions">
            <button className="btn btn-secondary" onClick={() => setCompare(new Set())}>초기화</button>
            <button className="btn btn-primary" disabled={compareRows.length < 2}
              onClick={() => setShowCompare(true)}>비교하기</button>
          </div>
        </div>
      )}

      {detailCd && (
        <div className="overlay" onClick={() => { setDetailCd(null); setDetail(null); }}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <div>
                <div className="sheet-title">{detail?.institution.finance_nm ?? "불러오는 중..."}</div>
                <div className="sheet-sub">
                  {detail?.institution.region_name ?? ""}
                  {detail?.institution.finance_cd ? ` · ${detail.institution.finance_cd}` : ""}
                </div>
              </div>
              <button className="icon-btn" onClick={() => { setDetailCd(null); setDetail(null); }}>✕</button>
            </div>
            {detailLoading && <div className="detail-loading"><div className="loader" /></div>}
            {detail && <DetailContent detail={detail} />}
          </div>
        </div>
      )}

      {showCompare && compareRows.length >= 2 && (
        <div className="overlay" onClick={() => setShowCompare(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <div><div className="sheet-title">농협 비교</div></div>
              <button className="icon-btn" onClick={() => setShowCompare(false)}>✕</button>
            </div>
            <CompareContent rows={compareRows} />
          </div>
        </div>
      )}
    </div>
  );
}

function SparkKpiCard({
  label, value, sub, negative, accent, bars,
}: {
  label: string;
  value: string;
  sub?: string;
  negative?: boolean;
  accent?: boolean;
  bars: { v: number }[];
}) {
  return (
    <div className={`spark-card ${accent ? "accent" : ""}`}>
      <div className="spark-left">
        <div className="spark-label">{label}</div>
        <div className={`spark-value ${negative ? "neg" : ""}`}>{value}</div>
        {sub && <div className="spark-sub">{sub}</div>}
      </div>
      <div className="spark-chart">
        <ResponsiveContainer width="100%" height={48}>
          <BarChart data={bars} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
            <Bar
              dataKey="v"
              radius={[2, 2, 0, 0]}
              fill={accent ? CB_BLUE : CB_BLUE_DIM}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function DetailContent({ detail }: { detail: InstitutionDetailResponse }) {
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
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="month" tickFormatter={(v) => formatMonth(String(v))}
                    tick={{ fontSize: 11, fill: "#A8ACB3" }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={(v) => fmtShortAxis(Number(v))}
                    tick={{ fontSize: 11, fill: "#A8ACB3" }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip content={<ChartTooltip />} />
                  <Line type="monotone" dataKey="assets" name="자산" stroke={CB_BLUE} strokeWidth={2.5} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="liab" name="부채" stroke={CB_DOWN} strokeWidth={2} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="equity" name="자본" stroke={CB_UP} strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="detail-section">
            <div className="section-title">당기순이익 추이</div>
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={ts} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="month" tickFormatter={(v) => formatMonth(String(v))}
                    tick={{ fontSize: 11, fill: "#A8ACB3" }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={(v) => fmtShortAxis(Number(v))}
                    tick={{ fontSize: 11, fill: "#A8ACB3" }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="netIncome" name="당기순이익" fill={CB_BLUE} radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      ) : (
        <div className="empty">시계열 데이터가 없어요</div>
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
        {rows.map((r, i) => (
          <span key={r.finance_cd} className="legend-item">
            <span className="legend-dot" style={{ background: COMPARE_COLORS[i] }} />
            {r.finance_nm}
          </span>
        ))}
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
                    <div className="compare-bar-track">
                      <div className="compare-bar-fill"
                        style={{ width: `${pct}%`, background: COMPARE_COLORS[i] }} />
                    </div>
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
  return (
    <div className="kpi">
      <div className="kpi-label">{label}</div>
      <div className={`kpi-value ${negative ? "neg" : ""}`}>{value}</div>
    </div>
  );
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
