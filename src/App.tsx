import { useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar,
  XAxis, YAxis, Tooltip,
} from "recharts";

import type {
  DashboardResponse,
  DashboardRow,
  InstitutionDetailResponse,
  Observation,
} from "./lib";

import {
  formatKrw,
  formatKrwShort,
  formatPercent,
  formatMonth,
  calcLiabilityRatio,
  valueOf,
} from "./lib";

type SortKey = "assets" | "liabilityRatio" | "netIncome" | "name";
const PAGE_SIZE = 30;
const COMPARE_COLORS = ["#3182F6", "#03B26C", "#F04452"];

export default function App() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  const summary = useMemo(() => {
    if (!data) return null;
    const rows = data.institutions;
    const assets = rows.reduce((s, r) => s + (valueOf(r, "SQ003:A") ?? 0), 0);
    const liab = rows.reduce((s, r) => s + (valueOf(r, "SQ004:A4") ?? 0), 0);
    const eq = rows.reduce((s, r) => s + (valueOf(r, "SQ004:AA") ?? 0), 0);
    const ni = rows.reduce((s, r) => s + (valueOf(r, "SQ005:A") ?? 0), 0);
    return { count: rows.length, assets, liabilityRatio: eq ? (liab / eq) * 100 : 0, netIncome: ni };
  }, [data]);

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

  const regionStats = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, { name: string; count: number; assets: number; netIncome: number }>();
    for (const row of data.institutions) {
      const name = row.region_name || "지역 미분류";
      const item = map.get(name) ?? { name, count: 0, assets: 0, netIncome: 0 };
      item.count += 1;
      item.assets += valueOf(row, "SQ003:A") ?? 0;
      item.netIncome += valueOf(row, "SQ005:A") ?? 0;
      map.set(name, item);
    }
    return [...map.values()].sort((a, b) => b.assets - a.assets);
  }, [data]);


  return (
    <div className="app">
      <header className="header">
        <div className="header-inner">
          <div className="brand">
            <div className="brand-mark">C</div>
            <div>
              <div className="brand-title">COOP INSIGHT</div>
              <div className="brand-sub">전국 지역농협 재무 비교</div>
            </div>
          </div>
          {data && data.base_months.length > 0 && (
            <span className="pill">
              기준 {formatMonth(data.base_months[data.base_months.length - 1])}
            </span>
          )}
        </div>
      </header>

      <main className="container">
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
              <div className="summary-grid">
                <SummaryCard label="전체 농협" value={`${summary.count.toLocaleString("ko-KR")}개`} sub="활성 조합" />
                <SummaryCard label="총 자산" value={formatKrw(summary.assets)} sub="합산" />
                <SummaryCard label="평균 부채비율" value={formatPercent(summary.liabilityRatio)} sub="부채 ÷ 자본" />
                <SummaryCard
                  label="당기순이익 합계"
                  value={formatKrw(summary.netIncome)}
                  sub={formatMonth(data.base_months[data.base_months.length - 1] ?? "") + " 기준"}
                  negative={summary.netIncome < 0}
                />
              </div>
            )}

            <section className="dashboard-overview">
              <div className="section-heading">
                <div>
                  <div className="eyebrow">NATIONAL OVERVIEW</div>
                  <h1>전국 지역농협 현황</h1>
                  <p>전국 농협의 최신 재무정보를 권역별로 살펴보세요.</p>
                </div>
                <div className="overview-meta">
                  <span className="status-dot" />
                  {formatMonth(data.base_months[data.base_months.length - 1] ?? "")} 기준 데이터
                </div>
              </div>

              <div className="overview-grid">
                <section className="card region-map-card">
                  <div className="panel-heading">
                    <div>
                      <h2>권역별 농협 분포</h2>
                      <p>지역을 선택하면 해당 농협 목록을 확인할 수 있어요.</p>
                    </div>
                    {region !== "ALL" && (
                      <button className="text-button" onClick={() => setRegion("ALL")}>전체 보기</button>
                    )}
                  </div>
                  <div className="map-and-legend">
                    <div className="korea-map" role="group" aria-label="권역 선택">
                      <div className="map-shape" />
                      {regionStats.map((item, index) => {
                        const positions: Record<string, [number, number]> = {
                          "서울": [48, 23], "서울특별시": [48, 23],
                          "경기": [56, 17], "경기도": [56, 17],
                          "인천": [34, 26], "인천광역시": [34, 26],
                          "강원": [76, 24], "강원도": [76, 24], "강원특별자치도": [76, 24],
                          "충북": [62, 39], "충청북도": [62, 39],
                          "충남": [35, 43], "충청남도": [35, 43], "대전": [51, 48], "대전광역시": [51, 48],
                          "세종": [45, 39], "세종특별자치시": [45, 39],
                          "전북": [40, 61], "전라북도": [40, 61], "전북특별자치도": [40, 61],
                          "광주": [30, 76], "광주광역시": [30, 76],
                          "전남": [43, 83], "전라남도": [43, 83],
                          "경북": [76, 53], "경상북도": [76, 53], "대구": [72, 64], "대구광역시": [72, 64],
                          "경남": [65, 79], "경상남도": [65, 79], "부산": [83, 82], "부산광역시": [83, 82],
                          "울산": [88, 70], "울산광역시": [88, 70], "제주": [23, 96], "제주특별자치도": [23, 96]
                        };
                        const key = Object.keys(positions).find(k => item.name.includes(k));
                        const [x, y] = key ? positions[key] : [18 + (index % 5) * 16, 18 + Math.floor(index / 5) * 22];
                        return (
                          <button
                            key={item.name}
                            className={`map-point ${region === item.name ? "active" : ""}`}
                            style={{ left: `${x}%`, top: `${y}%` }}
                            onClick={() => setRegion(item.name)}
                            title={`${item.name} · ${item.count.toLocaleString()}개`}
                          >
                            <span className="map-point-dot" />
                            <span className="map-point-label">{item.name.replace(/특별자치도|특별자치시|광역시|특별시|도$/g, "")}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="region-legend">
                      {regionStats.slice(0, 8).map((item, index) => (
                        <button key={item.name} className={`region-legend-row ${region === item.name ? "active" : ""}`}
                          onClick={() => setRegion(item.name)}>
                          <span className="legend-rank">{String(index + 1).padStart(2, "0")}</span>
                          <span className="region-legend-name">{item.name}</span>
                          <strong>{item.count.toLocaleString()}개</strong>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <section className="card region-chart-card">
                  <div className="panel-heading">
                    <div>
                      <h2>권역별 자산 규모</h2>
                      <p>최신 기준월의 지역별 자산 합계</p>
                    </div>
                    <span className="chart-unit">단위: 억원</span>
                  </div>
                  <div className="region-chart">
                    <ResponsiveContainer width="100%" height={280}>
                      <BarChart data={regionStats.slice(0, 9).map(x => ({ ...x, assetsEok: x.assets / 100000 }))} layout="vertical"
                        margin={{ top: 4, right: 16, left: 8, bottom: 4 }}>
                        <XAxis type="number" hide />
                        <YAxis type="category" dataKey="name" width={72} tick={{ fontSize: 12, fill: "#6B7684" }} axisLine={false} tickLine={false} />
                        <Tooltip formatter={(v: any) => [`${Number(v).toLocaleString("ko-KR", { maximumFractionDigits: 0 })}억원`, "자산"]} />
                        <Bar dataKey="assetsEok" fill="#3182F6" radius={[0, 6, 6, 0]} barSize={17} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="chart-footnote">지역별 합산값이며, 개별 조합의 상세 재무정보는 목록에서 확인할 수 있습니다.</div>
                </section>
              </div>

              <div className="insight-strip">
                <div>
                  <span className="insight-label">가장 많은 농협이 등록된 지역</span>
                  <strong>{[...regionStats].sort((a, b) => b.count - a.count)[0]?.name ?? "—"}</strong>
                </div>
                <div>
                  <span className="insight-label">해당 지역 기관 수</span>
                  <strong>{([ ...regionStats ].sort((a, b) => b.count - a.count)[0]?.count ?? 0).toLocaleString()}개</strong>
                </div>
                <div>
                  <span className="insight-label">전국 비교 대상</span>
                  <strong>{data.institutions.length.toLocaleString()}개 조합</strong>
                </div>
              </div>
            </section>

            <div className="list-section-heading">
              <div>
                <div className="eyebrow">INSTITUTION DIRECTORY</div>
                <h2>{region === "ALL" ? "전체 지역농협" : `${region} 농협 목록`}</h2>
                <p>농협을 선택하면 실제 적재된 재무 관측치와 추이를 확인할 수 있습니다.</p>
              </div>
            </div>

            <div className="card filter-bar">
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
                  className="input" type="search" placeholder="농협 이름 또는 코드"
                  value={q} onChange={(e) => setQ(e.target.value)}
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
              <div className="filter-count">{filtered.length.toLocaleString("ko-KR")}개</div>
            </div>

            <div className="card table-card">
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: 44 }} />
                    <th>농협</th><th>지역</th>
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
                          type="checkbox" checked={compare.has(row.finance_cd)}
                          onChange={() => toggleCompare(row.finance_cd)}
                          aria-label="비교 선택"
                        />
                      </td>
                      <td>
                        <div className="inst-name">{row.finance_nm}</div>
                        <div className="inst-code">{row.finance_cd}</div>
                      </td>
                      <td>{row.region_name || "—"}</td>
                      <td className="num">{formatKrw(valueOf(row, "SQ003:A"))}</td>
                      <td className="num">{formatKrw(valueOf(row, "SQ004:A4"))}</td>
                      <td className="num">{formatKrw(valueOf(row, "SQ004:AA"))}</td>
                      <td className="num">{formatPercent(calcLiabilityRatio(row))}</td>
                      <td className={`num ${(valueOf(row, "SQ005:A") ?? 0) < 0 ? "neg" : ""}`}>
                        {formatKrw(valueOf(row, "SQ005:A"))}
                      </td>
                    </tr>
                  ))}
                  {paged.length === 0 && (
                    <tr><td colSpan={8} className="empty-cell">조건에 맞는 농협이 없어요</td></tr>
                  )}
                </tbody>
              </table>

              {totalPages > 1 && (
                <div className="pagination">
                  <button className="btn btn-ghost" disabled={safePage === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}>이전</button>
                  <span className="page-info">{(safePage + 1).toLocaleString("ko-KR")} / {totalPages.toLocaleString("ko-KR")}</span>
                  <button className="btn btn-ghost" disabled={safePage >= totalPages - 1}
                    onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}>다음</button>
                </div>
              )}
            </div>
          </>
        )}
        <footer className="dashboard-footer">
          <span>COOP INSIGHT</span>
          <span>전국 지역농협 재무 데이터 모니터링</span>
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

function SummaryCard({ label, value, sub, negative }: {
  label: string; value: string; sub?: string; negative?: boolean;
}) {
  return (
    <div className="summary-card">
      <div className="summary-label">{label}</div>
      <div className={`summary-value ${negative ? "neg" : ""}`}>{value}</div>
      {sub && <div className="summary-sub">{sub}</div>}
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
        <KPI label="자산총계" value={formatKrw(assets)} />
        <KPI label="부채총계" value={formatKrw(liab)} />
        <KPI label="자본총계" value={formatKrw(equity)} />
        <KPI label="부채비율" value={formatPercent(liabilityRatio)} />
        <KPI label="당기순이익" value={formatKrw(netIncome)} negative={(netIncome ?? 0) < 0} />
      </div>

      {ts.length > 0 ? (
        <>
          <div className="detail-section">
            <div className="section-title">자산 · 부채 · 자본 추이</div>
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height={240}>
                <LineChart data={ts} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <XAxis dataKey="month" tickFormatter={(v) => formatMonth(String(v))}
                    tick={{ fontSize: 11, fill: "#8B95A1" }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={(v) => formatKrwShort(Number(v))}
                    tick={{ fontSize: 11, fill: "#8B95A1" }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip content={<ChartTooltip />} />
                  <Line type="monotone" dataKey="assets" name="자산" stroke="#3182F6" strokeWidth={2.5} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="liab" name="부채" stroke="#F04452" strokeWidth={2} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="equity" name="자본" stroke="#03B26C" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="detail-section">
            <div className="section-title">당기순이익 추이</div>
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={ts} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <XAxis dataKey="month" tickFormatter={(v) => formatMonth(String(v))}
                    tick={{ fontSize: 11, fill: "#8B95A1" }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={(v) => formatKrwShort(Number(v))}
                    tick={{ fontSize: 11, fill: "#8B95A1" }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="netIncome" name="당기순이익" fill="#3182F6" radius={[6, 6, 0, 0]} />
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
            {roa != null && <KPI label="ROA" value={formatPercent(roa, 2)} />}
            {roe != null && <KPI label="ROE" value={formatPercent(roe, 2)} />}
            {ldr != null && <KPI label="예대율" value={formatPercent(ldr)} />}
            {npl != null && <KPI label="고정이하여신비율" value={formatPercent(npl, 2)} />}
          </div>
        </div>
      )}
    </div>
  );
}

function CompareContent({ rows }: { rows: DashboardRow[] }) {
  const metrics = [
    { key: "SQ003:A", label: "자산총계", fmt: formatKrw },
    { key: "SQ004:A4", label: "부채총계", fmt: formatKrw },
    { key: "SQ004:AA", label: "자본총계", fmt: formatKrw },
    { key: "SQ005:A", label: "당기순이익", fmt: formatKrw },
    { key: "SQ008:C", label: "ROA", fmt: (v: any) => formatPercent(v, 2) },
    { key: "SQ008:D", label: "ROE", fmt: (v: any) => formatPercent(v, 2) },
    { key: "SQ009:C", label: "예대율", fmt: (v: any) => formatPercent(v) },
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
                const pct = v == null ? 0 : Math.abs(v) / max * 100;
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
          <span className="chart-tooltip-value">{formatKrw(p.value)}</span>
        </div>
      ))}
    </div>
  );
}
