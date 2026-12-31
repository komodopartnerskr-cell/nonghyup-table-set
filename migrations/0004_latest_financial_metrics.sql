-- Reduce dashboard reads and maintain one latest row per institution/account.
CREATE INDEX IF NOT EXISTS idx_obs_institution_account_month
ON financial_observations(finance_cd, list_no, account_cd, base_month DESC);

CREATE INDEX IF NOT EXISTS idx_obs_base_month
ON financial_observations(base_month);

CREATE TABLE IF NOT EXISTS latest_financial_metrics (
  finance_cd TEXT NOT NULL,
  list_no TEXT NOT NULL,
  account_cd TEXT NOT NULL,
  term TEXT NOT NULL,
  base_month TEXT NOT NULL,
  value REAL,
  raw_value TEXT,
  unit TEXT,
  fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (finance_cd, list_no, account_cd)
);

INSERT INTO latest_financial_metrics
  (finance_cd,list_no,account_cd,term,base_month,value,raw_value,unit,fetched_at)
SELECT finance_cd,list_no,account_cd,term,base_month,value,raw_value,unit,fetched_at
FROM (
  SELECT o.*,
    ROW_NUMBER() OVER (
      PARTITION BY finance_cd,list_no,account_cd
      ORDER BY base_month DESC,
        CASE term WHEN 'Y' THEN 3 WHEN 'H' THEN 2 WHEN 'Q' THEN 1 ELSE 0 END DESC
    ) AS rn
  FROM financial_observations o
)
WHERE rn=1;

CREATE TRIGGER IF NOT EXISTS trg_latest_metrics_insert
AFTER INSERT ON financial_observations
BEGIN
  INSERT INTO latest_financial_metrics
    (finance_cd,list_no,account_cd,term,base_month,value,raw_value,unit,fetched_at)
  VALUES
    (NEW.finance_cd,NEW.list_no,NEW.account_cd,NEW.term,NEW.base_month,NEW.value,NEW.raw_value,NEW.unit,NEW.fetched_at)
  ON CONFLICT(finance_cd,list_no,account_cd) DO UPDATE SET
    term=excluded.term,
    base_month=excluded.base_month,
    value=excluded.value,
    raw_value=excluded.raw_value,
    unit=excluded.unit,
    fetched_at=excluded.fetched_at
  WHERE excluded.base_month > latest_financial_metrics.base_month
     OR (excluded.base_month = latest_financial_metrics.base_month AND
       CASE excluded.term WHEN 'Y' THEN 3 WHEN 'H' THEN 2 WHEN 'Q' THEN 1 ELSE 0 END >
       CASE latest_financial_metrics.term WHEN 'Y' THEN 3 WHEN 'H' THEN 2 WHEN 'Q' THEN 1 ELSE 0 END);
END;

CREATE TRIGGER IF NOT EXISTS trg_latest_metrics_update
AFTER UPDATE ON financial_observations
BEGIN
  INSERT INTO latest_financial_metrics
    (finance_cd,list_no,account_cd,term,base_month,value,raw_value,unit,fetched_at)
  SELECT finance_cd,list_no,account_cd,term,base_month,value,raw_value,unit,fetched_at
  FROM financial_observations
  WHERE finance_cd=NEW.finance_cd AND list_no=NEW.list_no AND account_cd=NEW.account_cd
  ORDER BY base_month DESC,
    CASE term WHEN 'Y' THEN 3 WHEN 'H' THEN 2 WHEN 'Q' THEN 1 ELSE 0 END DESC
  LIMIT 1
  ON CONFLICT(finance_cd,list_no,account_cd) DO UPDATE SET
    term=excluded.term,base_month=excluded.base_month,value=excluded.value,
    raw_value=excluded.raw_value,unit=excluded.unit,fetched_at=excluded.fetched_at;
END;
