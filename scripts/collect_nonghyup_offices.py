#!/usr/bin/env python3
"""Collect missing local-cooperative addresses from NH's official directory.

Safety rules:
- Only institutions with a blank address are candidates.
- Match normalized names exactly; ambiguous names/addresses go to review.
- Never replace an existing address or touch financial observations.
- Require every official directory page to be fetched and validated before D1 import.
"""
from __future__ import annotations
import csv, http.cookiejar, json, os, re, sys, time, urllib.parse, urllib.request
from collections import defaultdict
from pathlib import Path
from html.parser import HTMLParser

START_URL = "https://www.nonghyup.com/introduce/organization/nhInfo.do"
API = os.getenv("API_BASE_URL", "https://nonghyup-table-set.komodopartnerskr.workers.dev").rstrip("/")
TOKEN = os.getenv("IMPORT_TOKEN", "")
OUT = Path("office-location-output")
OUT.mkdir(exist_ok=True)
HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; NHInsightDataCollector/2.0; +https://github.com/komodopartnerskr-cell/nonghyup-table-set)",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}
JAR = http.cookiejar.CookieJar()
OPENER = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(JAR))

def clean(s):
    return re.sub(r"\s+", " ", (s or "").replace("\xa0", " ")).strip()

def norm_name(s):
    s = clean(s)
    s = re.sub(r"\([^)]*\)", "", s)
    s = s.replace("농업협동조합", "농협").replace("축산업협동조합", "축협")
    s = re.sub(r"\s+", "", s)
    s = re.sub(r"(본점|본소|본부)$", "", s)
    return re.sub(r"[^0-9A-Za-z가-힣]", "", s)

REGION_ALIASES = {
    "서울": ["서울특별시"], "부산": ["부산광역시"], "대구": ["대구광역시"],
    "인천": ["인천광역시"], "광주": ["광주광역시"], "대전": ["대전광역시"],
    "울산": ["울산광역시"], "세종": ["세종특별자치시"],
    "경기": ["경기도"], "강원": ["강원특별자치도", "강원도"],
    "충북": ["충청북도"], "충남": ["충청남도"],
    "전북": ["전북특별자치도", "전라북도"], "전남": ["전라남도"],
    "경북": ["경상북도"], "경남": ["경상남도"],
    "제주": ["제주특별자치도", "제주도"],
}

def address_matches_region(address, region):
    region = clean(region)
    if region not in REGION_ALIASES:
        return None
    return any(address.startswith(prefix) for prefix in REGION_ALIASES[region])

def request_html(url, form=None, attempts=8):
    last = None
    for attempt in range(1, attempts + 1):
        try:
            body = urllib.parse.urlencode(form).encode("utf-8") if form is not None else None
            headers = dict(HEADERS)
            headers["Referer"] = START_URL
            if body is not None:
                headers["Content-Type"] = "application/x-www-form-urlencoded"
            req = urllib.request.Request(url, data=body, headers=headers, method="POST" if body is not None else "GET")
            with OPENER.open(req, timeout=60) as response:
                raw = response.read()
                charset = response.headers.get_content_charset() or "utf-8"
            html = raw.decode(charset, errors="replace")
            if len(html) < 3000:
                raise RuntimeError(f"응답 HTML이 비정상적으로 짧음({len(html)}자)")
            return html
        except Exception as exc:
            last = exc
            wait = min(30, attempt * 3)
            print(f"[RETRY] {attempt}/{attempts}: {exc} / {wait}s 후 재시도", flush=True)
            if attempt < attempts:
                time.sleep(wait)
    raise RuntimeError(f"공식 주소 페이지 요청 최종 실패: {last}")

class Rows(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows, self.row, self.cell = [], None, None
    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.cell = []
        elif tag == "br" and self.cell is not None:
            self.cell.append(" ")
    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)
    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None and self.row is not None:
            self.row.append(clean("".join(self.cell)))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            if self.row:
                self.rows.append(self.row)
            self.row = None

def extract(html):
    parser = Rows()
    parser.feed(html)
    found = []
    for cells in parser.rows:
        if len(cells) < 4:
            continue
        name, address, phone = clean(cells[0]), clean(cells[2]), clean(cells[3])
        if not name or not address:
            continue
        if not re.search(r"(특별시|광역시|특별자치시|특별자치도|도)\s", address):
            continue
        if not re.search(r"(시|군|구)\s", address):
            continue
        if not re.search(r"(농협|축협|원예농협|낙농농협)", name):
            continue
        found.append({"office_name": name, "address": address, "phone": phone})
    return found, parser.rows

def load_institutions():
    req = urllib.request.Request(API + "/api/db?kind=institutions&limit=10000", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as response:
        payload = json.loads(response.read().decode("utf-8"))
    rows = payload.get("data") or []
    if not rows:
        raise RuntimeError("D1 기관 마스터가 비어 있습니다.")
    all_rows, missing = [], []
    for row in rows:
        cd, name = row.get("finance_cd"), clean(row.get("finance_nm"))
        if not cd or not name:
            continue
        item = {"finance_cd": cd, "finance_nm": name, "existing_address": clean(row.get("address")),
                "sector_cd": row.get("sector_cd"), "sector_nm": row.get("sector_nm"),
                "region_name": row.get("region_name"), "city_name": row.get("city_name")}
        all_rows.append(item)
        if not item["existing_address"] and "[폐]" not in name:
            missing.append(item)
    if not missing:
        print("[INFO] 주소 누락 기관이 없습니다.")
    return all_rows, missing

def main():
    all_rows, missing = load_institutions()
    closed_count = sum(1 for row in all_rows if "[폐]" in row["finance_nm"])
    print(f"[INFO] D1 기관 {len(all_rows)}개 / 폐쇄 기관 제외 {closed_count}개 / 주소 수집 대상 {len(missing)}개")
    if not missing:
        return

    first = request_html(START_URL)
    page_numbers = [int(x) for x in re.findall(r"fn_psad_select_brdList\((\d+)\)", first)]
    last_page = max(page_numbers or [1])
    print(f"[INFO] 농협 공식 주소목록 페이지: 1~{last_page}")

    (OUT / "source_page_debug.html").write_text(first, encoding="utf-8")
    all_records, fingerprints, failed = {}, set(), []
    for page in range(1, last_page + 1):
        try:
            html = first if page == 1 else request_html(START_URL, {
                "pageIndex": str(page), "checkCcwnm": "", "indexRegion": "entire",
                "searchCcwnm": "", "searchWrd": "",
            })
            rows, raw_rows = extract(html)
            fingerprint = tuple(sorted((x["office_name"], x["address"]) for x in rows))
            if page > 1 and fingerprint and fingerprint in fingerprints:
                raise RuntimeError("이전 페이지와 동일한 결과가 반환됨(페이지 이동 실패 가능성)")
            if fingerprint:
                fingerprints.add(fingerprint)
            for row in rows:
                all_records[(norm_name(row["office_name"]), row["address"])] = row
            print(f"[PAGE] {page}/{last_page}: {len(rows)}개 주소 / 누적 {len(all_records)}", flush=True)
            time.sleep(0.25)
        except Exception as exc:
            failed.append({"page": page, "error": str(exc)})
            print(f"[PAGE-ERROR] {page}/{last_page}: {exc}", flush=True)

    diagnostics = {
        "expected_pages": last_page, "completed_pages": last_page - len(failed),
        "unique_offices": len(all_records), "failed_pages": failed,
    }
    (OUT / "collection_diagnostics.json").write_text(json.dumps(diagnostics, ensure_ascii=False, indent=2), encoding="utf-8")
    if failed:
        raise RuntimeError(f"공식 페이지 수집 검증 실패: {len(failed)}페이지 누락. D1 반영하지 않음")

    targets_by_name = defaultdict(list)
    for inst in missing:
        targets_by_name[norm_name(inst["finance_nm"])].append(inst)
    sources_by_name = defaultdict(list)
    for row in all_records.values():
        sources_by_name[norm_name(row["office_name"])].append(row)

    accepted, review = [], []
    # Resolve same-name institutions with D1 province metadata before flagging ambiguity.
    for key, targets in targets_by_name.items():
        source_rows = sources_by_name.get(key, [])
        if not source_rows:
            for target in targets:
                review.append({**target, "reason": "공식 주소목록 정확한 기관명 매칭 없음"})
            continue

        # Closed institutions must not inherit a current cooperative's address.
        active_targets = [t for t in targets if "[폐]" not in t["finance_nm"]]
        closed_targets = [t for t in targets if "[폐]" in t["finance_nm"]]
        for target in closed_targets:
            review.append({**target, "reason": "폐쇄 표시 기관: 현행 주소 자동 연결 제외"})

        for target in active_targets:
            region = clean(target.get("region_name"))
            regional_sources = [x for x in source_rows if address_matches_region(x["address"], region) is True]
            region_known = region in REGION_ALIASES
            candidates = regional_sources if region_known else source_rows
            unique_addresses = sorted({x["address"] for x in candidates})

            if not candidates:
                review.append({**target, "reason": "기관명은 일치하지만 D1 지역과 공식 주소 지역이 불일치 또는 후보 없음",
                               "candidate_addresses": sorted({x["address"] for x in source_rows})})
                continue

            if len(unique_addresses) > 1:
                main_rows = [x for x in candidates if re.search(r"(본점|본소|본부)", x["office_name"])]
                main_addresses = {x["address"] for x in main_rows}
                if len(main_addresses) == 1:
                    chosen = next(x for x in main_rows if x["address"] in main_addresses)
                else:
                    review.append({**target, "reason": "동일 지역 내 복수 주소 존재",
                                   "candidate_addresses": unique_addresses})
                    continue
            else:
                chosen = next(x for x in candidates if x["address"] == unique_addresses[0])

            accepted.append({
                "finance_cd": target["finance_cd"], "finance_nm": target["finance_nm"],
                "address": chosen["address"], "office_name": chosen["office_name"],
                "phone": chosen["phone"], "location_source": "NH_OFFICIAL_NHINFO",
                "sector_cd": target.get("sector_cd"), "sector_nm": target.get("sector_nm"),
                "region_name": target.get("region_name"), "city_name": target.get("city_name"),
            })

    fields = ["finance_cd", "finance_nm", "address", "office_name", "phone", "location_source", "sector_cd", "sector_nm", "region_name", "city_name"]
    with (OUT / "verified_missing_addresses.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=fields); writer.writeheader(); writer.writerows(accepted)
    (OUT / "address_review.json").write_text(json.dumps(review, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[RESULT] 공식 주소 {len(all_records)}개 / 자동 매칭 {len(accepted)}개 / 검토 {len(review)}개")

    if not accepted:
        print("[WARN] 자동 매칭 주소가 없어 D1 변경 없음")
        return
    if not TOKEN:
        raise RuntimeError("IMPORT_TOKEN이 없어 D1 반영을 중단합니다.")
    # Import only address fields for blank-address institutions; observations are untouched.
    payload = {"institutions": [
        {"finance_cd": x["finance_cd"], "finance_nm": x["finance_nm"], "address": x["address"],
         "sector_cd": x.get("sector_cd"), "sector_nm": x.get("sector_nm"),
         "region_name": x.get("region_name"), "city_name": x.get("city_name")}
        for x in accepted
    ], "observations": []}
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(API + "/api/import", data=data, headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {TOKEN}",
        "User-Agent": HEADERS["User-Agent"],
    }, method="POST")
    with urllib.request.urlopen(req, timeout=180) as response:
        result = json.loads(response.read().decode("utf-8"))
    print(f"[D1] 주소 반영 결과: {result}")

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        sys.exit(1)
