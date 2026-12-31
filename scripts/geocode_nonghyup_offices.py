#!/usr/bin/env python3
"""Geocode official Nonghyup head-office addresses with Kakao Local API."""
from __future__ import annotations
import csv, json, os, sys, time, urllib.parse, urllib.request, urllib.error
from pathlib import Path

API = os.getenv("API_BASE_URL", "https://nonghyup-table-set.komodopartnerskr.workers.dev").rstrip("/")
TOKEN = os.getenv("IMPORT_TOKEN", "")
KAKAO_KEY = os.getenv("KAKAO_REST_API_KEY", "")
OUT = Path("geocode-output")
OUT.mkdir(exist_ok=True)
HEADERS = {"User-Agent": "NHInsightGeocoder/1.0"}

def get_institutions():
    req = urllib.request.Request(API + "/api/db?kind=institutions&limit=10000", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.loads(r.read().decode("utf-8"))
    return data.get("data") or []

def geocode(address: str):
    url = "https://dapi.kakao.com/v2/local/search/address.json?" + urllib.parse.urlencode({"query": address, "size": 5})
    req = urllib.request.Request(url, headers={"Authorization": f"KakaoAK {KAKAO_KEY}", **HEADERS})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                payload = json.loads(r.read().decode("utf-8"))
            docs = payload.get("documents") or []
            if not docs:
                return None
            # Prefer road-address result when Kakao supplies one; otherwise use the first exact address result.
            doc = next((d for d in docs if d.get("road_address")), docs[0])
            road = doc.get("road_address") or {}
            addr = doc.get("address") or {}
            matched = road.get("address_name") or addr.get("address_name") or doc.get("address_name") or ""
            return {"longitude": float(doc["x"]), "latitude": float(doc["y"]), "matched_address": matched}
        except urllib.error.HTTPError as e:
            if e.code == 429 or 500 <= e.code < 600:
                wait = min(60, 2 ** (attempt + 1))
                print(f"[RETRY] Kakao HTTP {e.code}; {wait}s 대기")
                time.sleep(wait)
                continue
            raise RuntimeError(f"Kakao HTTP {e.code}: {e.read().decode('utf-8', errors='replace')[:300]}")
        except (TimeoutError, urllib.error.URLError) as e:
            if attempt == 4: raise
            time.sleep(2 ** attempt)
    return None

def valid_kr(lat, lng):
    return 32.5 <= lat <= 39.5 and 124.0 <= lng <= 132.0

def main():
    if not KAKAO_KEY: raise RuntimeError("KAKAO_REST_API_KEY Secret이 없습니다.")
    if not TOKEN: raise RuntimeError("IMPORT_TOKEN Secret이 없습니다.")
    institutions = get_institutions()
    print(f"[INFO] D1 기관 {len(institutions)}개 로드")
    success, failed, invalid = [], [], []
    for i, inst in enumerate(institutions, 1):
        cd, name, address = inst.get("finance_cd"), inst.get("finance_nm"), (inst.get("address") or "").strip()
        if not cd or not address:
            failed.append({"finance_cd": cd, "finance_nm": name, "address": address, "reason": "주소 없음"})
            continue
        try:
            result = geocode(address)
            if not result:
                failed.append({"finance_cd": cd, "finance_nm": name, "address": address, "reason": "검색 결과 없음"})
            elif not valid_kr(result["latitude"], result["longitude"]):
                invalid.append({"finance_cd": cd, "finance_nm": name, "address": address, **result, "reason": "대한민국 좌표 범위 밖"})
            else:
                success.append({"finance_cd": cd, "finance_nm": name, "address": address, **result, "provider": "KAKAO"})
        except Exception as e:
            failed.append({"finance_cd": cd, "finance_nm": name, "address": address, "reason": str(e)})
        if i % 50 == 0 or i == len(institutions):
            print(f"[PROGRESS] {i}/{len(institutions)} / 성공 {len(success)} / 실패 {len(failed)} / 범위오류 {len(invalid)}")
        time.sleep(0.18)
    fields = ["finance_cd","finance_nm","address","latitude","longitude","matched_address","provider"]
    with (OUT / "geocoded.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w=csv.DictWriter(f, fieldnames=fields); w.writeheader(); w.writerows(success)
    (OUT / "unmatched.json").write_text(json.dumps(failed, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "invalid_coordinates.json").write_text(json.dumps(invalid, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "summary.json").write_text(json.dumps({"institutions":len(institutions),"success":len(success),"failed":len(failed),"invalid":len(invalid)}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[RESULT] 좌표 성공 {len(success)} / 실패 {len(failed)} / 범위 오류 {len(invalid)}")
    if not success: raise RuntimeError("유효 좌표가 0건이라 D1 반영을 중단합니다.")
    payload={"coordinates":[{"finance_cd":x["finance_cd"],"latitude":x["latitude"],"longitude":x["longitude"],"matched_address":x["matched_address"],"provider":"KAKAO"} for x in success]}
    req=urllib.request.Request(API+"/api/import", data=json.dumps(payload,ensure_ascii=False).encode(), headers={"Content-Type":"application/json","Authorization":f"Bearer {TOKEN}"}, method="POST")
    with urllib.request.urlopen(req,timeout=180) as r: result=json.loads(r.read().decode())
    print(f"[D1] 좌표 반영 결과: {result}")

if __name__=="__main__":
    try: main()
    except Exception as e:
        print(f"[ERROR] {e}", file=sys.stderr); sys.exit(1)
