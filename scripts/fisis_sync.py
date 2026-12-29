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
    # 1) XML 선언에서 인코딩 추출 (예: encoding="euc-kr" 또는 encoding="EUC-KR")
    enc_match = re.search(rb'encoding=["\']([^"\']+)["\']', raw[:200])
    if enc_match:
        encoding = enc_match.group(1).decode("ascii", errors="ignore").strip()
    else:
        encoding = "utf-8"

    # 2) 해당 인코딩으로 디코딩 (EUC-KR/CP949 모두 처리)
    try:
        text = raw.decode(encoding, errors="replace")
    except LookupError:
        text = raw.decode("utf-8", errors="replace")

    # 3) XML 선언 제거 — ElementTree가 인코딩을 다시 해석하지 않도록
    text = re.sub(r'<\?xml[^>]*\?>', '', text, count=1)

    # 4) UTF-8 문자열로 파싱
    root = ET.fromstring(text)
    # ... 이하 기존 코드 그대로 유지
    # FISIS error envelope: surface the original error instead of silently returning no data.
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
    # Deduplicate nested/repeated candidates.
    seen, out = set(), []
    for row in rows:
        sig = json.dumps(row, ensure_ascii=False, sort_keys=True)
        if sig not in seen:
            seen.add(sig); out.append(row)
    return out

def call(endpoint: str, params: dict) -> tuple[list[dict], str]:
    if not KEY:
        raise RuntimeError("FISIS_AUTH 환경변수에 발급받은 API 키를 설정하세요.")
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
    ap.add_argument("--finance-codes", help="선별한 지역농협 finance_cd 목록 JSON 파일")
    ap.add_argument("--metrics", help="검증한 통계표/계정 코드 매핑 JSON 파일")
    ap.add_argument("--start-annual", default="202112")
    ap.add_argument("--end-annual", default="202512")
    ap.add_argument("--start-quarter", default="202201")
    ap.add_argument("--end-quarter", default="202612")
    ap.add_argument("--delay", type=float, default=0.35)
    ap.add_argument("--import-url", help="Cloudflare Pages /api/import URL (optional)")
    args = ap.parse_args()
    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)

    companies, raw = call("companySearch", {"partDiv": "Q"})
    save(out/"company_search.json", companies)
    (out/"company_search.xml").write_text(raw, encoding="utf-8")
    print(f"[1/4] companySearch rows={len(companies)}")
    # The sector/category fields vary by API schema/version. Preserve the full catalog
    # and only auto-suggest candidates; never silently assume all returned institutions are co-ops.
    candidates = [r for r in companies if "농업협동조합" in " ".join(r.values()) or "농협" in " ".join(r.values())]
    save(out/"nonghyup_candidates_review.json", candidates)
    print(f"      농협 명칭 후보={len(candidates)}; finance_cd와 권역 필드를 확인해 선별하세요.")

    if not args.finance_codes or not args.metrics:
        print("[2/4] 목록/계정 메타데이터 확인을 위해 finance-codes 및 metrics 설정 후 재실행하세요.")
        return
    finance_codes = json.loads(Path(args.finance_codes).read_text(encoding="utf-8"))
    metrics = json.loads(Path(args.metrics).read_text(encoding="utf-8"))
    # Catalog response is retained per selected institution to discover the correct list_no/account_cd.
    catalogs = {}
    for idx, finance_cd in enumerate(finance_codes, 1):
        rows, xml = call("statisticsListSearch", {"lrgDiv": "Q"})
        catalogs[finance_cd] = rows
        (out/f"statistics_{finance_cd}.xml").write_text(xml, encoding="utf-8")
        print(f"[2/4] statistics {idx}/{len(finance_codes)} {finance_cd}: {len(rows)} tables")
        time.sleep(args.delay)
    save(out/"statistics_catalogs.json", catalogs)

    # Fetch account catalogs once per unique list number; retain raw metadata.
    list_nos = sorted({m["list_no"] for m in metrics})
    accounts = {}
    for idx, list_no in enumerate(list_nos, 1):
        rows, xml = call("accountListSearch", {"listNo": list_no})
        accounts[list_no] = rows
        (out/f"accounts_{list_no}.xml").write_text(xml, encoding="utf-8")
        print(f"[3/4] accounts {idx}/{len(list_nos)} {list_no}: {len(rows)} accounts")
        time.sleep(args.delay)
    save(out/"account_catalogs.json", accounts)

    # Download selected accounts for every coop for annual and quarterly terms.
    observations, failures = [], []
    for ci, finance_cd in enumerate(finance_codes, 1):
        for metric in metrics:
            for term, start, end in (("Y", args.start_annual, args.end_annual),
                                     ("Q", args.start_quarter, args.end_quarter)):
                params = {"financeCd": finance_cd, "listNo": metric["list_no"],
                          "term": term, "startBaseMm": start, "endBaseMm": end}
                try:
                    rows, _ = call("statisticsInfoSearch", params)
                    for row in rows:
                        row_account = pick(row, "accountCd", "account_cd")
                        if row_account and row_account != metric["account_cd"]:
                            continue
                        month = pick(row, "baseMonth", "baseMm", "base_month", "date")
                        value_field = metric.get("value_field", "a")
                        raw_value = pick(row, value_field)
                        # Preserve the raw row and only coerce numeric values conservatively.
                        numeric = None
                        candidate = raw_value.replace(",", "")
                        if candidate and re.fullmatch(r"-?\d+(?:\.\d+)?", candidate):
                            numeric = float(candidate)
                        observations.append({
                            "finance_cd": finance_cd, "list_no": metric["list_no"],
                            "account_cd": metric["account_cd"], "term": term,
                            "base_month": month, "value": numeric,
                            "raw_value": raw_value, "unit": metric.get("unit"),
                            "source_payload": json.dumps(row, ensure_ascii=False)
                        })
                except Exception as exc:
                    failures.append({"finance_cd":finance_cd,"metric":metric,"term":term,"error":str(exc)})
                time.sleep(args.delay)
        print(f"[4/4] data {ci}/{len(finance_codes)} {finance_cd}")
    save(out/"observations.json", observations)
    save(out/"failures.json", failures)
    print(f"완료: observations={len(observations)}, failures={len(failures)}")
    print("주의: 원본 XML/계정 컬럼 정의를 확인해 값 열과 base_month를 검증한 뒤 D1에 적재하세요.")

if __name__ == "__main__":
    try: main()
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr); sys.exit(1)
