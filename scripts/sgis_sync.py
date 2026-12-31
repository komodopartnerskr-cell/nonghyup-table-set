#!/usr/bin/env python3
"""Collect SGIS census context and import regional indicators into Cloudflare D1."""
import argparse
import json
import os
import sys
import urllib.parse
import urllib.request

BASE = "https://sgisapi.mods.go.kr/OpenAPI3"
PROVINCES = ["11", "21", "22", "23", "24", "25", "26", "29", "31", "32", "33", "34", "35", "36", "37", "38", "39"]


def get_json(url, params):
    req = urllib.request.Request(
        url + "?" + urllib.parse.urlencode(params),
        headers={"User-Agent": "NH-INSIGHT-data-sync/1.0"},
    )
    with urllib.request.urlopen(req, timeout=45) as res:
        return json.loads(res.read().decode("utf-8"))


def num(value):
    if value is None or str(value).strip() in ("", "N/A", "-"):
        return None
    try:
        return float(str(value).replace(",", ""))
    except (TypeError, ValueError):
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--import-url", required=True)
    ap.add_argument("--years", default="2020,2025")
    args = ap.parse_args()

    token = os.getenv("SGIS_ACCESS_TOKEN", "")
    if not token:
        key = os.getenv("SGIS_CONSUMER_KEY", "")
        secret = os.getenv("SGIS_CONSUMER_SECRET", "")
        if not key or not secret:
            raise SystemExit(
                "Set SGIS_CONSUMER_KEY and SGIS_CONSUMER_SECRET (or SGIS_ACCESS_TOKEN)."
            )
        auth = get_json(
            BASE + "/auth/authentication.json",
            {"consumer_key": key, "consumer_secret": secret},
        )
        if str(auth.get("errCd", "0")) != "0":
            raise RuntimeError("SGIS authentication failed: " + str(auth))
        token = auth.get("result", {}).get("accessToken") or auth.get("accessToken")
        if not token:
            raise RuntimeError("SGIS authentication response did not contain accessToken.")

    rows = []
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

    years = [int(x.strip()) for x in args.years.split(",") if x.strip()]
    for year in years:
        for province in PROVINCES:
            data = get_json(
                BASE + "/stats/population.json",
                {
                    "accessToken": token,
                    "year": year,
                    "adm_cd": province,
                    "low_search": 1,
                },
            )
            err_cd = str(data.get("errCd", "0"))

            # Some administrative codes have no records for a given census year.
            # Skip only the no-results response; stop on all other API errors.
            if err_cd == "-100":
                print(f"SGIS {year} / {province}: 데이터 없음 - 다음 지역 진행")
                continue
            if err_cd != "0":
                raise RuntimeError(f"SGIS {year}/{province}: {data}")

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
            print(f"SGIS {year} / {province}: accumulated {len(rows)} rows")

    os.makedirs("data", exist_ok=True)
    payload = {"regionalIndicators": rows}
    with open("data/sgis_regional_payload.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)

    if not rows:
        raise RuntimeError("SGIS returned no regional indicator rows; nothing was imported.")

    import_token = os.getenv("IMPORT_TOKEN", "")
    if not import_token:
        raise SystemExit("Payload saved; set IMPORT_TOKEN to send it to D1.")

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        args.import_url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + import_token,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as res:
        print(res.read().decode())
    print(f"Imported {len(rows)} regional indicators.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("ERROR:", exc, file=sys.stderr)
        sys.exit(1)
