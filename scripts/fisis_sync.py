#!/usr/bin/env python3
"""FISIS catalog/data collector. Uses only Python standard library."""
from __future__ import annotations
import argparse, json, os, re, sys, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

BASE = os.getenv("FISIS_BASE_URL", "https://fisis.fss.or.kr/openapi").rstrip("/")
KEY = os.getenv("FISIS_AUTH", "")
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/xml,text/xml,application/json,*/*",
}

def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]

def xml_rows(raw: bytes) -> list[dict]:
    enc_match = re.search(rb'encoding=["\']([^"\']+)["\']', raw[:200])
    encoding = enc_match.group(1).decode("ascii", errors="ignore").strip() if enc_match else "utf-8"
    try:
        text = raw.decode(encoding, errors="replace")
    except LookupError:
        text = raw.decode("utf-8", errors="replace")
    text = re.sub(r'<\?xml[^>]*\?>', '', text, count=1)

    root = ET.fromstring(text)
    code = next((e.text for e in root.iter() if local(e.tag).lower() in {"errcd", "errorcode"} and e.text), None)
    msg = next((e.text for e in root.iter() if local(e.tag).lower() in {"errormsg", "errmsg", "message"} and e.text), None)
    if code and code not in {"000", "0"}:
        raise RuntimeError(f"FISIS error {code}: {msg or 'no message'}")

    rows = []
    for node in root.iter():
        children = list(node)
        if children and any(list(c) for c in children):
            continue
        if children:
            row = {local(c.tag): (c.text or "").strip() for c in children if not list(c)}
            if row:
                rows.append(row)
    seen, out = set(), []
    for row in rows:
        sig = json.dumps(row, ensure_ascii=False, sort_keys=True)
        if sig not in seen:
            seen.add(sig); out.append(row)
    return out

def call(endpoint: str, params: dict) -> tuple[list[dict], str]:
    if not KEY:
        raise RuntimeError("FISIS_AUTH 환경변수가 없습니다.")
    query = urllib.parse.urlencode({"auth": KEY, "lang": "kr", **params})
    url = f"{BASE}/{endpoint}.xml?{query}"
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as response:
        raw = response.read()
    return xml_rows(raw), raw.decode("utf-8", errors="replace")

def pick(row: dict, *keys: str) -> str:
    lower = {k.lower(): v for k, v in row.items()}
    for key in keys:
        if lower.get(key.lower()):
            return lower[key.lower()]
    return ""

def save(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/fisis")
    ap.add_argument("--finance-codes")
    ap.add_argument("--metrics")
    ap.add_argument("--start-annual", default="202112")
    ap.add_argument("--end-annual", default="202512")
    ap.add_argument("--start-quarter", default="202201")
    ap.add_argument("--end-quarter", default="202612")
    ap.add_argument("--delay", type=float, default=0.35)
    ap.add_argument("--import-url")
    args = ap.parse_args()
    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)

    # [1/4] companySearch
    companies, raw = call("companySearch", {"partDiv": "Q"})
    save(out / "company_search.json", companies)
    (out / "company_search.xml").write_text(raw, encoding="utf-8")
    print(f"[1/4] companySearch rows={len(companies)}")

    candidates = [r for r in companies if "농업협동조합" in " ".join(r.values()) or "농협" in " ".join(r.values())]
    save(out / "nonghyup_candidates_review.json", candidates)
    print(f"      농협 명칭 후보={len(candidates)}")

    if not args.finance_codes or not args.metrics:
        print("[2/4] finance-codes/metrics 없음. 여기서 종료.")
        return

    finance_codes = json.loads(Path(args.finance_codes).read_text(encoding="utf-8"))
    metrics = json.loads(Path(args.metrics).read_text(encoding="utf-8"))
    print(f"      finance_codes={len(finance_codes)}, metrics={len(metrics)}")

    # [2/4] statisticsListSearch
    rows, xml = call("statisticsListSearch", {"lrgDiv": "Q"})
    save(out / "statistics_catalog_Q.json", rows)
    (out / "statistics_catalog_Q.xml").write_text(xml, encoding="utf-8")
    print(f"[2/4] statistics catalog: {len(rows)} tables")

    # [3/4] accountListSearch
    list_nos = sorted({m["list_no"] for m in metrics})
    accounts = {}
    for idx, list_no in enumerate(list_nos, 1):
        rows, xml = call("accountListSearch", {"listNo": list_no})
        accounts[list_no] = rows
        (out / f"accounts_{list_no}.json").write_text(
            json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"[3/4] accounts {idx}/{len(list_nos)} {list_no}: {len(rows)} accounts")
        time.sleep(args.delay)
    save(out / "account_catalogs.json", accounts)

    # [4/4] statisticsInfoSearch — accountCd 명시적으로 전달
    observations, failures = [], []
    first_call = True
    total = len(finance_codes)
    for ci, finance_cd in enumerate(finance_codes, 1):
        for metric in metrics:
            list_no = metric["list_no"]
            account_cd = metric["account_cd"]
            for term, start, end in (("Y", args.start_annual, args.end_annual),
                                     ("Q", args.start_quarter, args.end_quarter)):
                params = {
                    "financeCd": finance_cd,
                    "listNo": list_no,
                    "accountCd": account_cd,
                    "term": term,
                    "startBaseMm": start,
                    "endBaseMm": end,
                }
                try:
                    rows, raw_xml = call("statisticsInfoSearch", params)
                    if first_call:
                        print(f"DEBUG first statisticsInfoSearch call:")
                        print(f"  params={params}")
                        print(f"  rows_count={len(rows)}")
                        if rows:
                            print(f"  first_row_keys={list(rows[0].keys())}")
                            print(f"  first_row={rows[0]}")
                        else:
                            print(f"  raw_xml_first_500={raw_xml[:500]}")
                        first_call = False
                    for row in rows:
                        row_account = pick(row, "accountCd", "account_cd")
                        if row_account and row_account != account_cd:
                            continue
                        month = pick(row, "baseMonth", "baseMm", "base_month", "date")
                        value_field = metric.get("value_field", "a")
                        raw_value = pick(row, value_field)
                        numeric = None
                        candidate = raw_value.replace(",", "")
                        if candidate and re.fullmatch(r"-?\d+(?:\.\d+)?", candidate):
                            numeric = float(candidate)
                        observations.append({
                            "finance_cd": finance_cd,
                            "list_no": list_no,
                            "account_cd": account_cd,
                            "term": term,
                            "base_month": month,
                            "value": numeric,
                            "raw_value": raw_value,
                            "unit": metric.get("unit"),
                            "source_payload": json.dumps(row, ensure_ascii=False),
                        })
                except Exception as exc:
                    failures.append({
                        "finance_cd": finance_cd, "list_no": list_no,
                        "account_cd": account_cd, "term": term, "error": str(exc),
                    })
                time.sleep(args.delay)
        if ci % 10 == 0 or ci == total:
            print(f"[4/4] {ci}/{total} {finance_cd} | obs={len(observations)} fail={len(failures)}")

    save(out / "observations.json", observations)
    save(out / "failures.json", failures)
    print(f"완료: observations={len(observations)}, failures={len(failures)}")

if __name__ == "__main__":
    try: main()
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr); sys.exit(1)
