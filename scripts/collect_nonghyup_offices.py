#!/usr/bin/env python3
"""Collect local Nonghyup head-office addresses from NH branch directory and sync to D1.

The source directory lists branches, not just cooperatives. We therefore only accept
an exact institution-name match (optionally followed by 본점/본소/본부), and never
guess a head-office address from a similarly named branch.
"""
from __future__ import annotations

import csv
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import deque
from pathlib import Path
from html.parser import HTMLParser

BASE = "https://www.nonghyup.com"
START_URLS = [
    "https://www.nonghyup.com/introduce/organization/nhInfo.do",
    "https://nonghyup.com/introduce/organization/nhInfo.do",
]
API = os.getenv("API_BASE_URL", "https://nonghyup-table-set.komodopartnerskr.workers.dev").rstrip("/")
TOKEN = os.getenv("IMPORT_TOKEN", "")
ARTIFACT_DIR = Path("artifacts")
OUT_DIR = Path("office-location-output")
OUT_DIR.mkdir(exist_ok=True)

HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; NHInsightDataCollector/1.0; +https://github.com/komodopartnerskr-cell/nonghyup-table-set)",
    "Accept": "text/html,application/xhtml+xml",
}

def clean(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").replace("\xa0", " ")).strip()

def norm_name(s: str) -> str:
    s = clean(s)
    s = re.sub(r"\([^)]*\)", "", s)
    s = re.sub(r"\s+", "", s)
    s = re.sub(r"(본점|본소|본부)$", "", s)
    return re.sub(r"[^0-9A-Za-z가-힣]", "", s)

def get(url: str) -> str:
    last_error = None
    for attempt in range(1, 5):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=40) as r:
                raw = r.read()
                charset = r.headers.get_content_charset() or "utf-8"
            return raw.decode(charset, errors="replace")
        except Exception as e:
            last_error = e
            print(f"[RETRY] 페이지 요청 {attempt}/4 실패: {url} / {e}")
            time.sleep(attempt * 2)
    raise RuntimeError(f"공식 사이트 접속 실패: {url} / {last_error}")

class TableParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = None
        self.cell = None
        self.in_table = False
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "tr":
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.cell = []
        elif tag == "br" and self.cell is not None:
            self.cell.append(" ")
    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None and self.row is not None:
            self.row.append(clean("".join(self.cell)))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            if self.row:
                self.rows.append(self.row)
            self.row = None
    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

def extract_rows(html: str):
    p = TableParser()
    p.feed(html)
    out = []
    for cells in p.rows:
        # NH official organization page: cooperative name, postal code, address, phone, homepage.
        if len(cells) < 4:
            continue
        name = clean(cells[0])
        address = clean(cells[2])
        phone = clean(cells[3])
        if not name or not address:
            continue
        if not re.search(r"(특별시|광역시|특별자치시|특별자치도|도)\s", address):
            continue
        if not re.search(r"(시|군|구)\s", address):
            continue
        if not re.search(r"(농협|축협|원예농협|낙농농협)", name):
            continue
        out.append({"office_name": name, "address": address, "phone": phone, "raw": cells})
    return out

def discover_next_urls(html: str, current: str):
    urls = set()
    # Pagination anchors and javascript links.
    for href in re.findall(r'''href\s*=\s*["']([^"']+)["']''', html, re.I):
        if "list_branch.jsp" in href or re.search(r"(page|pageNo|currentPage)", href, re.I):
            u = urllib.parse.urljoin(current, href)
            if urllib.parse.urlparse(u).netloc in {"www.nonghyup.com", "nonghyup.com"}:
                urls.add(u)
    for js in re.findall(r'''(?:location\.href|location)\s*=\s*["']([^"']+)["']''', html, re.I):
        u = urllib.parse.urljoin(current, js)
        if urllib.parse.urlparse(u).netloc == urllib.parse.urlparse(BASE).netloc:
            urls.add(u)
    return urls

def load_institutions():
    # Read the live institution master from D1 API. Do not depend on optional
    # regional artifact files, which may not exist in the default checkout.
    url = API + "/api/db?kind=institutions&limit=10000"
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as r:
        payload = json.loads(r.read().decode("utf-8"))
    rows = payload.get("data") or []
    by_name = {}
    for x in rows:
        cd, name = x.get("finance_cd"), clean(x.get("finance_nm", ""))
        if cd and name:
            by_name[norm_name(name)] = {
                "finance_cd": cd,
                "finance_nm": name,
                "existing_address": clean(x.get("address", "")),
            }
    if not by_name:
        raise RuntimeError("D1 /api/db에서 FISIS 기관 목록을 가져오지 못했습니다.")
    return by_name

def main():
    by_name = load_institutions()
    print(f"[INFO] D1 기관명 {len(by_name)}개 로드")
    queue = deque(START_URLS)
    seen_urls, records = set(), {}
    while queue and len(seen_urls) < 80:
        url = queue.popleft()
        if url in seen_urls:
            continue
        seen_urls.add(url)
        try:
            html = get(url)
        except Exception as e:
            print(f"[WARN] 페이지 수집 실패: {url} / {e}")
            continue
        rows = extract_rows(html)
        if len(seen_urls) == 1:
            (OUT_DIR / "source_page_debug.html").write_text(html, encoding="utf-8")
            p = TableParser(); p.feed(html)
            onclicks = re.findall(r"""onclick\s*=\s*["']([^"']+)["']""", html, re.I)
            scripts = re.findall(r"""<script[^>]+src\s*=\s*["']([^"']+)["']""", html, re.I)
            (OUT_DIR / "pagination_debug.json").write_text(json.dumps({
                "rows": p.rows[:8], "onclicks": onclicks[:80], "scripts": scripts[:80]
            }, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"[DEBUG] 공식 농협 조직현황 HTML {len(html)}자 / 테이블 행 {len(p.rows)}개 / onclick {len(onclicks)}개 / script {len(scripts)}개")
            for sample in p.rows[:5]:
                print(f"[DEBUG-ROW] {sample[:6]}")
        for row in rows:
            key = (norm_name(row["office_name"]), row["address"])
            records[key] = row
        next_urls = discover_next_urls(html, url)
        for nxt in sorted(next_urls):
            if nxt not in seen_urls:
                queue.append(nxt)
        print(f"[PAGE] {len(seen_urls)}페이지 / 현재 페이지 추출 {len(rows)}행 / 누적 사무소 행 {len(records)} / 다음 링크 {len(next_urls)}개")
        time.sleep(0.25)

    matched, review = [], []
    for row in records.values():
        office_norm = norm_name(row["office_name"])
        # Exact normalized match only; allow official suffixes already removed by norm_name.
        inst = by_name.get(office_norm)
        if inst:
            matched.append({**inst, "address": row["address"], "office_name": row["office_name"],
                            "phone": row["phone"], "location_source": "NH_TTMAP_OFFICIAL"})
    # A cooperative may have multiple matching records; prefer one explicitly marked 본점/본소.
    best = {}
    for x in matched:
        cd = x["finance_cd"]
        rank = 0 if re.search(r"본점|본소", x["office_name"]) else 1
        if cd not in best or rank < best[cd]["_rank"]:
            best[cd] = {**x, "_rank": rank}
    matched = [{k:v for k,v in x.items() if k != "_rank"} for x in best.values()]

    matched_codes = {x["finance_cd"] for x in matched}
    for n, inst in by_name.items():
        if inst["finance_cd"] not in matched_codes:
            review.append({"finance_cd": inst["finance_cd"], "finance_nm": inst["finance_nm"],
                           "reason": "공식 영업점 목록에서 정확한 본점명 매칭 실패"})

    matched.sort(key=lambda x: x["finance_nm"])
    with (OUT_DIR / "nonghyup_head_offices.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=["finance_cd","finance_nm","existing_address","office_name","address","phone","location_source"])
        w.writeheader(); w.writerows(matched)
    (OUT_DIR / "unmatched_institutions.json").write_text(json.dumps(review, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"[RESULT] 공식 목록 행 {len(records)} / 주소 매칭 {len(matched)} / 미매칭 {len(review)}")
    if len(records) < 100:
        raise RuntimeError("공식 농협 조직현황의 페이지네이션을 아직 완전히 수집하지 못했습니다. 진단 파일을 확인할 수 있도록 D1 반영을 중단합니다.")
    if not matched:
        raise RuntimeError("FISIS 기관명과 일치하는 본점 주소가 없습니다. D1 반영을 중단합니다.")

    if not TOKEN:
        print("[WARN] IMPORT_TOKEN 없음: CSV만 생성하고 D1 반영은 생략")
        return
    # Import only the institution metadata. Never send observations from this workflow.
    payload = {"institutions": [
        {"finance_cd": x["finance_cd"], "finance_nm": x["finance_nm"],
         "address": x["address"], "region_name": "", "city_name": ""}
        for x in matched
    ], "observations": []}
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(API + "/api/import", data=data, headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {TOKEN}",
        "User-Agent": HEADERS["User-Agent"]
    }, method="POST")
    with urllib.request.urlopen(req, timeout=180) as r:
        result = json.loads(r.read().decode("utf-8"))
    print(f"[D1] 기관 주소 반영 결과: {result}")

if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"[ERROR] {e}", file=sys.stderr)
        sys.exit(1)
