#!/usr/bin/env python3
"""Import a previously geocoded CSV artifact into Cloudflare D1."""
import csv, json, os, sys, urllib.error, urllib.request
from pathlib import Path

API = os.getenv("API_BASE_URL", "https://nonghyup-table-set.komodopartnerskr.workers.dev").rstrip("/")
TOKEN = os.getenv("IMPORT_TOKEN", "")
CSV_PATH = Path("geocode-output/geocoded.csv")

def main():
    if not TOKEN:
        raise RuntimeError("IMPORT_TOKEN Secret이 없습니다.")
    if not CSV_PATH.exists():
        raise RuntimeError(f"CSV 파일을 찾지 못했습니다: {CSV_PATH}")
    coordinates = []
    with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            cd = (row.get("finance_cd") or "").strip()
            lat, lng = float(row["latitude"]), float(row["longitude"])
            if not cd or not (32.5 <= lat <= 39.5 and 124 <= lng <= 132):
                continue
            coordinates.append({
                "finance_cd": cd,
                "latitude": lat,
                "longitude": lng,
                "matched_address": row.get("matched_address") or "",
                "provider": row.get("provider") or "KAKAO",
            })
    if not coordinates:
        raise RuntimeError("유효한 좌표가 없습니다.")
    print(f"[CHECK] D1 반영 대상 {len(coordinates)}건")
    payload = json.dumps({"coordinates": coordinates}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        API + "/api/import",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Authorization": f"Bearer {TOKEN}",
            # Cloudflare Browser Integrity Check blocks Python-urllib default UA
            # on workers.dev; identify this application with a descriptive UA.
            "User-Agent": "NH-Insight-D1-Importer/1.0 (+https://github.com/komodopartnerskr-cell/nonghyup-table-set)",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as response:
            body = response.read().decode("utf-8", errors="replace")
            print(f"[HTTP] {response.status}")
            print(f"[D1] {body}")
            result = json.loads(body)
            if response.status != 200 or not result.get("ok"):
                raise RuntimeError("D1 응답이 성공으로 확인되지 않았습니다.")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        print(f"[HTTP ERROR] {e.code} {e.reason}")
        print(f"[RESPONSE BODY] {body[:3000]}")
        print(f"[RESPONSE HEADERS] {dict(e.headers)}")
        raise RuntimeError(f"D1 import HTTP {e.code}: {body[:500]}") from e

if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"[ERROR] {e}", file=sys.stderr)
        sys.exit(1)
