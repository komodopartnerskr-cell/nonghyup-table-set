#!/usr/bin/env python3
"""Collect SGIS regional statistics and import them into Cloudflare D1.

The collector is deliberately tolerant of intermittent SGIS network failures:
- retries transient network/HTTP failures with exponential backoff;
- records failed administrative codes instead of discarding all collected data;
- imports successful rows with the existing idempotent D1 upsert endpoint.
Run the workflow again later to fill any temporarily missed regions.
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://sgisapi.mods.go.kr/OpenAPI3"
PROVINCES = [
    "11", "21", "22", "23", "24", "25", "26", "29",
    "31", "32", "33", "34", "35", "36", "37", "38", "39",
]
REQUEST_TIMEOUT = 90
MAX_ATTEMPTS = 5


def get_json(url, params, label):
    query = urllib.parse.urlencode(params)
    request_url = url + "?" + query
    last_error = None

    for attempt in range(1, MAX_ATTEMPTS + 1):
        req = urllib.request.Request(
            request_url,
            headers={
                "User-Agent": "Mozilla/5.0 (compatible; NH-INSIGHT-data-sync/1.0)",
                "Accept": "application/json",
                "Connection": "close",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT) as response:
                raw = response.read()
            return json.loads(raw.decode("utf-8"))

        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
            last_error = exc
            if attempt < MAX_ATTEMPTS:
                wait_seconds = min(5 * (2 ** (attempt - 1)), 60)
                print(
                    f"[재시도 {attempt}/{MAX_ATTEMPTS - 1}] {label}: "
                    f"{exc} / {wait_seconds}초 후 재요청",
                    flush=True,
                )
                time.sleep(wait_seconds)
            else:
                break

        except urllib.error.HTTPError as exc:
            last_error = exc
            if exc.code not in (408, 425, 429, 500, 502, 503, 504):
                raise RuntimeError(f"{label}: SGIS HTTP {exc.code}") from exc
            if attempt < MAX_ATTEMPTS:
                wait_seconds = min(5 * (2 ** (attempt - 1)), 60)
                print(
                    f"[재시도 {attempt}/{MAX_ATTEMPTS - 1}] {label}: "
                    f"HTTP {exc.code} / {wait_seconds}초 후 재요청",
                    flush=True,
                )
                time.sleep(wait_seconds)

    raise RuntimeError(f"{label}: {MAX_ATTEMPTS}회 요청 실패: {last_error}")


def num(value):
    if value is None or str(value).strip() in ("", "N/A", "-"):
        return None
    try:
        return float(str(value).replace(",", ""))
    except (TypeError, ValueError):
        return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--import-url", required=True)
    parser.add_argument("--years", default="2020,2025")
    args = parser.parse_args()

    token = os.getenv("SGIS_ACCESS_TOKEN", "")
    if not token:
        key = os.getenv("SGIS_CONSUMER_KEY", "")
        secret = os.getenv("SGIS_CONSUMER_SECRET", "")
        if not key or not secret:
            raise SystemExit(
                "GitHub Secrets에 SGIS_CONSUMER_KEY와 SGIS_CONSUMER_SECRET을 설정해야 합니다."
            )

        auth = get_json(
            BASE + "/auth/authentication.json",
            {"consumer_key": key, "consumer_secret": secret},
            "SGIS 인증",
        )
        if str(auth.get("errCd", "0")) != "0":
            raise RuntimeError("SGIS 인증 실패: " + str(auth))
        token = auth.get("result", {}).get("accessToken") or auth.get("accessToken")
        if not token:
            raise RuntimeError("SGIS 인증 응답에 accessToken이 없습니다.")

    fields = {
        "total_population": ("tot_ppltn", "명"),
        "average_age": ("avg_age", "세"),
        "aging_index": ("aged_child_idx", "명/100명"),
        "old_age_dependency": ("oldage_suprt_per", "명/100명"),
        "farm_households": ("nongga_cnt", "가구"),
        "farm_population": ("nongga_ppltn", "명"),
        "business_count": ("corp_cnt", "개"),
        "employee_count": ("employee_cnt", "명"),
    }

    years = [int(item.strip()) for item in args.years.split(",") if item.strip()]
    if not years:
        raise SystemExit("--years에 최소 1개 연도를 지정해야 합니다.")

    rows = []
    failed = []
    no_data = []

    for year in years:
        for province in PROVINCES:
            label = f"SGIS {year}/{province}"
            try:
                data = get_json(
                    BASE + "/stats/population.json",
                    {
                        "accessToken": token,
                        "year": year,
                        "adm_cd": province,
                        "low_search": 1,
                    },
                    label,
                )
            except Exception as exc:
                failed.append({"year": year, "province": province, "error": str(exc)})
                print(f"[수집 실패] {label}: {exc}", flush=True)
                continue

            err_cd = str(data.get("errCd", "0"))
            if err_cd == "-100":
                no_data.append({"year": year, "province": province})
                print(f"[데이터 없음] {label}: 다음 지역으로 진행", flush=True)
                continue
            if err_cd != "0":
                failed.append(
                    {"year": year, "province": province, "error": str(data)}
                )
                print(f"[API 오류] {label}: {data}", flush=True)
                continue

            region_rows = 0
            for record in data.get("result", []):
                code = str(record.get("adm_cd", ""))
                name = str(record.get("adm_nm", "")).strip()
                if len(code) != 5 or not name:
                    continue

                for metric, (field, unit) in fields.items():
                    value = num(record.get(field))
                    if value is not None:
                        rows.append(
                            {
                                "source": "SGIS_CENSUS",
                                "year": year,
                                "adm_cd": code,
                                "adm_nm": name,
                                "metric_key": metric,
                                "metric_value": value,
                                "unit": unit,
                            }
                        )
                        region_rows += 1

            print(
                f"[수집 완료] {label}: {region_rows:,}개 관측치 "
                f"(누적 {len(rows):,}개)",
                flush=True,
            )
            # Avoid sending requests too rapidly to the public SGIS API.
            time.sleep(1)

    if not rows:
        raise RuntimeError(
            "수집된 데이터가 0건입니다. SGIS API 상태와 인증 정보를 확인하세요."
        )

    os.makedirs("data", exist_ok=True)
    payload = {"regionalIndicators": rows}
    with open("data/sgis_regional_payload.json", "w", encoding="utf-8") as file:
        json.dump(payload, file, ensure_ascii=False)

    import_token = os.getenv("IMPORT_TOKEN", "")
    if not import_token:
        raise SystemExit("IMPORT_TOKEN이 없어 JSON 파일만 저장했습니다.")

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    # Prefer the workflow's configured API base URL when available, while
    # retaining --import-url as a fallback. This avoids losing a full SGIS
    # collection when one hostname has a temporary DNS resolution failure.
    api_base = os.getenv("API_BASE_URL", "").strip().rstrip("/")
    endpoints = []
    if api_base:
        endpoints.append(api_base if api_base.endswith("/api/import") else api_base + "/api/import")
    endpoints.append(args.import_url)
    endpoints = list(dict.fromkeys(url for url in endpoints if url))

    import_error = None
    uploaded = False
    for endpoint in endpoints:
        print(f"[D1 업로드 시도] {endpoint}", flush=True)
        for attempt in range(1, 7):
            import_req = urllib.request.Request(
                endpoint,
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + import_token,
                    "User-Agent": "NH-INSIGHT-data-sync/1.0",
                    "Connection": "close",
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(import_req, timeout=180) as response:
                    result = response.read().decode("utf-8")
                print("[D1 업로드 응답]", result, flush=True)
                uploaded = True
                import_error = None
                break
            except urllib.error.HTTPError as exc:
                import_error = exc
                # Authentication / validation errors will not be fixed by retrying.
                if exc.code not in (408, 425, 429, 500, 502, 503, 504):
                    raise RuntimeError(
                        f"D1 업로드 HTTP {exc.code}: {exc.read().decode('utf-8', errors='replace')[:1000]}"
                    ) from exc
                retryable = True
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                import_error = exc
                retryable = True

            if attempt < 6:
                wait_seconds = min(10 * (2 ** (attempt - 1)), 60)
                print(
                    f"[D1 업로드 재시도 {attempt}/5] {import_error} / "
                    f"{wait_seconds}초 후 재요청",
                    flush=True,
                )
                time.sleep(wait_seconds)
        if uploaded:
            break
        print(f"[D1 업로드 주소 실패] {endpoint}: {import_error}", flush=True)

    if not uploaded:
        raise RuntimeError(
            f"모든 D1 업로드 주소 실패. 마지막 오류: {import_error}. "
            "수집 결과는 data/sgis_regional_payload.json에 저장되어 있습니다."
        )

    print(f"[완료] D1 업로드 요청: {len(rows):,}개 관측치", flush=True)
    print(
        f"[요약] 데이터 없음 {len(no_data)}건 / 일시 수집 실패 {len(failed)}건",
        flush=True,
    )
    if failed:
        print(
            "[재수집 필요] " +
            json.dumps(failed, ensure_ascii=False),
            flush=True,
        )
        print(
            "일부 지역은 다음 실행에서 다시 수집할 수 있습니다. "
            "동일 키는 UPSERT되므로 재실행해도 중복 적재되지 않습니다.",
            flush=True,
        )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("ERROR:", exc, file=sys.stderr)
        sys.exit(1)
