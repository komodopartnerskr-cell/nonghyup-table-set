CREATE TABLE IF NOT EXISTS regional_context_observations (
  source TEXT NOT NULL,
  year INTEGER NOT NULL,
  adm_cd TEXT NOT NULL,
  adm_nm TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  metric_value REAL,
  unit TEXT,
  fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(source,year,adm_cd,metric_key)
);
CREATE INDEX IF NOT EXISTS idx_regional_context_year ON regional_context_observations(year,adm_cd);
CREATE INDEX IF NOT EXISTS idx_regional_context_metric ON regional_context_observations(metric_key,year);
