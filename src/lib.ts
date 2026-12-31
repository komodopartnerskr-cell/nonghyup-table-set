export interface Institution {
  finance_cd: string;
  finance_nm: string;
  address?: string;
  region_name?: string;
  city_name?: string;
}

export interface MetricValue {
  value: number;
  base_month: string;
  term: string;
}

export interface DashboardRow {
  finance_cd: string;
  finance_nm: string;
  region_name: string;
  city_name: string;
  address?: string;
  metrics: Record<string, MetricValue>;
}

export interface DashboardResponse {
  institutions: DashboardRow[];
  base_months: string[];
}

export interface Observation {
  list_no: string;
  account_cd: string;
  term: string;
  base_month: string;
  value: number | null;
  raw_value: string;
  unit: string;
}

export interface InstitutionDetailResponse {
  institution: Institution;
  observations: Observation[];
}

export function formatKrw(cheonwon: number | null | undefined): string {
  if (cheonwon == null || Number.isNaN(cheonwon)) return "—";
  const won = cheonwon * 1000;
  const abs = Math.abs(won);
  const sign = won < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}조원`;
  if (abs >= 1e8) return `${sign}${Math.round(abs / 1e8).toLocaleString()}억원`;
  if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4).toLocaleString()}만원`;
  return `${sign}${Math.round(abs).toLocaleString()}원`;
}

export function formatKrwShort(cheonwon: number): string {
  const won = cheonwon * 1000;
  const abs = Math.abs(won);
  if (abs >= 1e12) return `${(won / 1e12).toFixed(1)}조`;
  if (abs >= 1e8) return `${Math.round(won / 1e8).toLocaleString()}억`;
  if (abs >= 1e4) return `${Math.round(won / 1e4).toLocaleString()}만`;
  return `${Math.round(won).toLocaleString()}`;
}

export function formatPercent(v: number | null | undefined, digits = 1): string {
  if (v == null || Number.isNaN(v)) return "—";
  return `${v.toFixed(digits)}%`;
}

export function formatMonth(mm: string): string {
  if (!mm || mm.length < 6) return mm;
  const y = mm.slice(0, 4);
  const m = mm.slice(4, 6);
  if (m === "06") return `${y} 상반기`;
  if (m === "12") return `${y} 하반기`;
  return `${y}.${m}`;
}

export function calcLiabilityRatio(row: DashboardRow): number | null {
  const liab = row.metrics["SQ004:A4"]?.value;
  const eq = row.metrics["SQ004:AA"]?.value;
  if (liab == null || eq == null || eq === 0) return null;
  return (liab / eq) * 100;
}

export function valueOf(row: DashboardRow, key: string): number | null {
  return row.metrics[key]?.value ?? null;
}
