CREATE TABLE IF NOT EXISTS metric_definitions (
  metric_key TEXT PRIMARY KEY,
  metric_name TEXT NOT NULL,
  list_no TEXT NOT NULL,
  account_cd TEXT NOT NULL,
  expected_unit TEXT,
  display_unit TEXT,
  multiplier REAL NOT NULL DEFAULT 1,
  aggregation_rule TEXT NOT NULL DEFAULT 'latest',
  is_active INTEGER NOT NULL DEFAULT 1,
  verified_at TEXT,
  note TEXT,
  FOREIGN KEY(list_no, account_cd) REFERENCES account_catalog(list_no, account_cd)
);

-- 실제 FISIS 통계표/계정코드 응답을 검증한 뒤 metric_definitions에 매핑합니다.
-- 코드가 확인되기 전에는 임의 코드로 KPI를 연결하지 않습니다.
