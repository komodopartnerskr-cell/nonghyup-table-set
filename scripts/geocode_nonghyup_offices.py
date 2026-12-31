#!/usr/bin/env python3
"""Geocode only institutions that do not already have coordinates in D1."""
from __future__ import annotations
import csv, json, os, sys, time, urllib.parse, urllib.request, urllib.error
from pathlib import Path

API = os.getenv("API_BASE_URL", "https://nonghyup-table-set.komodopartnerskr.workers.dev").rstrip("/")
TOKEN = os.getenv("IMPORT_TOKEN", "")
KAKAO_KEY = os.getenv("KAKAO_REST_API_KEY", "")
OUT = Path("geocode-output")
OUT.mkdir(exist_ok=True)
HEADERS = {"User-Agent": "NHInsightGeocoder/2.0"}

def api_rows(kind):
    req = urllib.request.Request(API + f"/api/db?kind={kind}&limit=10000", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as response:
        payload = json.loads(response.read().decode("utf-8"))
    return payload.get("data") or []

def geocode(address):
    url = "https://dapi.kakao.com/v2/local/search/address.json?" + urllib.parse.urlencode({"query": address, "size": 5})
    req = urllib.request.Request(url, headers={"Authorization": f"KakaoAK {KAKAO_KEY}", **HEADERS})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                docs = (json.loads(response.read().decode("utf-8")).get("documents") or [])
            if not docs:
                return None
            doc = next((d for d in docs if d.get("road_address")), docs[0])
            road, addr = doc.get("road_address") or {}, doc.get("address") or {}
            return {"longitude": float(doc["x"]), "latitude": float(doc["y"]),
                    "matched_address": road.get("address_name") or addr.get("address_name") or doc.get("address_name") or ""}
        except urllib.error.HTTPError as exc:
            if exc.code == 429 or 500 <= exc.code < 600:
                wait = min(60, 2 ** (attempt + 1)); print(f"[RETRY] Kakao HTTP {exc.code}; {wait}s")
                time.sleep(wait); continue
            raise RuntimeError(f"Kakao HTTP {exc.code}: {exc.read().decode('utf-8', errors='replace')[:300]}")
        except (TimeoutError, urllib.error.URLError):
            if attempt == 4: raise
            time.sleep(2 ** attempt)
    return None

def valid_kr(lat, lng):
    return 32.5 <= lat <= 39.5 and 124.0 <= lng <= 132.0

def main():
    if not KAKAO_KEY: raise RuntimeError("KAKAO_REST_API_KEY Secret이 없습니다.")
    if not TOKEN: raise RuntimeError("IMPORT_TOKEN Secret이 없습니다.")
    institutions = api_rows("institutions")
    coordinates = api_rows("coordinates")
    existing = {str(x.get("finance_cd")) for x in coordinates if x.get("finance_cd")}
    targets = [x for x in institutions if x.get("finance_cd") and (x.get("address") or "").strip()
               and str(x["finance_cd"]) not in existing]
    print(f"[INFO] 전체 기관 {len(institutions)} / 기존 좌표 {len(existing)} / 신규 지오코딩 대상 {len(targets)}")
    success, failed, invalid = [], [], []
    for i, inst in enumerate(targets, 1):
        cd, name, address = inst["finance_cd"], inst.get("finance_nm"), inst["address"].strip()
        try:
            result = geocode(address)
            if not result:
                failed.append({"finance_cd": cd, "finance_nm": name, "address": address, "reason": "검색 결과 없음"})
            elif not valid_kr(result["latitude"], result["longitude"]):
                invalid.append({"finance_cd": cd, "finance_nm": name, "address": address, **result, "reason": "대한민국 좌표 범위 밖"})
            else:
                success.append({"finance_cd": cd, "finance_nm": name, "address": address, **result, "provider": "KAKAO"})
        except Exception as exc:
            failed.append({"finance_cd": cd, "finance_nm": name, "address": address, "reason": str(exc)})
        if i % 25 == 0 or i == len(targets):
            print(f"[PROGRESS] {i}/{len(targets)} / 성공 {len(success)} / 실패 {len(failed)} / 범위오류 {len(invalid)}")
        time.sleep(0.18)
    fields = ["finance_cd","finance_nm","address","latitude","longitude","matched_address","provider"]
    with (OUT / "newly_geocoded.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=fields); writer.writeheader(); writer.writerows(success)
    (OUT / "new_unmatched.json").write_text(json.dumps(failed, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "new_invalid_coordinates.json").write_text(json.dumps(invalid, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[RESULT] 신규 좌표 성공 {len(success)} / 실패 {len(failed)} / 범위 오류 {len(invalid)}")
    if not success:
        print("[INFO] 신규 좌표가 없어 D1 변경 없음")
        return
    payload = {"coordinates": [{"finance_cd": x["finance_cd"], "latitude": x["latitude"],
        "longitude": x["longitude"], "matched_address": x["matched_address"], "provider": "KAKAO"} for x in success]}
    req = urllib.request.Request(API + "/api/import", data=json.dumps(payload, ensure_ascii=False).encode(),
        headers={"Content-Type":"application/json", "Authorization":f"Bearer {TOKEN}", "User-Agent":HEADERS["User-Agent"]}, method="POST")
    with urllib.request.urlopen(req, timeout=180) as response:
        result = json.loads(response.read().decode("utf-8"))
    print(f"[D1] 신규 좌표 반영 결과: {result}")

if __name__ == "__main__":
    try: main()
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr); sys.exit(1)
