#!/usr/bin/env python3
"""FISIS 통계표/계정 카탈로그 덤프 (discovery용)"""
import json, os, re, sys, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

BASE = os.getenv("FISIS_BASE_URL", "https://fisis.fss.or.kr/openapi").rstrip("/")
KEY = os.getenv("FISIS_AUTH", "")
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/xml,text/xml,application/json,*/*",
}

def local(tag):
    return tag.rsplit("}", 1)[-1]

def parse_xml(raw):
    m = re.search(rb'encoding=["\']([^"\']+)["\']', raw[:200])
    enc = m.group(1).decode("ascii", errors="ignore") if m else "utf-8"
    try:
        text = raw.decode(enc, errors="replace")
    except LookupError:
        text = raw.decode("utf-8", errors="replace")
    text = re.sub(r'<\?xml[^>]*\?>', '', text, count=1)
    root = ET.fromstring(text)
    code = next((e.text for e in root.iter() if local(e.tag).lower() in {"errcd", "errorcode"} and e.text), None)
    msg = next((e.text for e in root.iter() if local(e.tag).lower() in {"errormsg", "errmsg", "message"} and e.text), None)
    if code and code not in {"000", "0"}:
        raise RuntimeError(f"FISIS error {code}: {msg or ''}")
    rows = []
    for node in root.iter():
        children = list(node)
        if children and any(list(c) for c in children):
            continue
        if children:
            row = {local(c.tag): (c.text or "").strip() for c in children if not list(c)}
            if row:
                rows.append(row)
    return rows

def call(endpoint, params):
    q = urllib.parse.urlencode({"auth": KEY, "lang": "kr", **params})
    url = f"{BASE}/{endpoint}.xml?{q}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=60) as r:
        return parse_xml(r.read())

def main():
    out = Path("data/fisis")
    out.mkdir(parents=True, exist_ok=True)

    print("[1/2] statisticsListSearch lrgDiv=Q")
    tables = call("statisticsListSearch", {"lrgDiv": "Q"})
    (out / "statistics_catalog_Q.json").write_text(
        json.dumps(tables, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"      tables={len(tables)}")
    for t in tables[:20]:
        print("     ", {k: t.get(k) for k in ("listNo", "listNm", "list_no", "list_nm") if k in t})

    list_nos = sorted({
        t.get("listNo") or t.get("list_no") or t.get("listno")
        for t in tables if t.get("listNo") or t.get("list_no") or t.get("listno")
    })
    print(f"[2/2] accountListSearch x {len(list_nos)}")
    for i, ln in enumerate(list_nos, 1):
        try:
            accounts = call("accountListSearch", {"listNo": ln})
        except Exception as e:
            print(f"  {i}/{len(list_nos)} listNo={ln} ERROR: {e}")
            continue
        (out / f"accounts_{ln}.json").write_text(
            json.dumps(accounts, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"  {i}/{len(list_nos)} listNo={ln}: {len(accounts)} accounts")
        time.sleep(0.35)

if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)
