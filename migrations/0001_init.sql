PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS institutions (
  finance_cd TEXT PRIMARY KEY,
  finance_nm TEXT NOT NULL,
  sector_cd TEXT,
  sector_nm TEXT,
  address TEXT,
  region_code TEXT,
  region_name TEXT,
  city_name TEXT,
  source TEXT NOT NULL DEFAULT 'FISIS',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS statistics_catalog (
  list_no TEXT PRIMARY KEY,
  list_nm TEXT NOT NULL,
  finance_cd TEXT,
  term_codes TEXT,
  description TEXT,
  source_payload TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS account_catalog (
  list_no TEXT NOT NULL,
  account_cd TEXT NOT NULL,
  account_nm TEXT NOT NULL,
  unit TEXT,
  parent_account_cd TEXT,
  source_payload TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (list_no, account_cd)
);

CREATE TABLE IF NOT EXISTS financial_observations (
  finance_cd TEXT NOT NULL,
  list_no TEXT NOT NULL,
  account_cd TEXT NOT NULL,
  term TEXT NOT NULL CHECK(term IN ('Y','Q','H')),
  base_month TEXT NOT NULL,
  value REAL,
  raw_value TEXT,
  unit TEXT,
  source_payload TEXT,
  fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (finance_cd, list_no, account_cd, term, base_month),
  FOREIGN KEY(finance_cd) REFERENCES institutions(finance_cd)
);

CREATE INDEX IF NOT EXISTS idx_obs_period ON financial_observations(term, base_month);
CREATE INDEX IF NOT EXISTS idx_obs_metric ON financial_observations(list_no, account_cd);
CREATE INDEX IF NOT EXISTS idx_inst_region ON institutions(region_name, city_name);
