CREATE TABLE IF NOT EXISTS institution_coordinates (
  finance_cd TEXT PRIMARY KEY,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  matched_address TEXT,
  provider TEXT NOT NULL DEFAULT 'KAKAO',
  geocoded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(finance_cd) REFERENCES institutions(finance_cd)
);
CREATE INDEX IF NOT EXISTS idx_coordinates_lat_lng
ON institution_coordinates(latitude, longitude);
