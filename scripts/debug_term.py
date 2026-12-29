#!/usr/bin/env python3
"""term 값 후보 테스트 (한 농협으로 각 term 시도)"""
import json, os, re, sys, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET

BASE = os.getenv("FISIS_BASE_URL", "https://fisis.fss.or.kr/openapi").rstrip("/")
KEY = os.getenv("FISIS_AUTH", "")
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/xml,text/xml,*/*",
}

def local(tag): return tag.rsplit("}", 1)[-1]

def parse(raw: bytes):
    m = re.search(rb'encoding=["\']([^"\']+)["\']', raw[:200])
    enc = m.group(1).decode("ascii", errors="ignore") if m else "utf-8"
    try: text = raw.decode(enc, errors="replace")
    except LookupError: text = raw.decode("utf-8", errors="replace")
    text = re.sub(r'<\?xml[^>]*\?>', '', text, count=1)
    root = ET.fromstring(text)
    err_cd = next((e.text for e in root.iter()
                   if local(e.tag).lower().replace("_", "") in {"errcd", "errorcode"} and e.text), None)
    err_msg = next((e.text for e in root.iter()
                    if local(e.tag).lower().replace("_", "") in {"errmsg", "errormsg", "message"} and e.text), None)
    rows = []
    for node in root.iter():
        children = list(node)
        if children and any(list(c) for c in children): continue
        if children:
            row = {local(c.tag): (c.text or "").strip() for c in children if not list(c)}
            if row: rows.append(row)
    return err_cd, err_msg, rows

def call(endpoint, params):
    q = urllib.parse.urlencode({"auth": KEY, "lang": "kr", **params})
    with urllib.request.urlopen(
        urllib.request.Request(f"{BASE}/{endpoint}.xml?{q}", headers=HEADERS), timeout=60
    ) as r:
        return parse(r.read())

def main():
    finance_cd = "0010027321011"     # 간동농협 (강원도)
    list_no    = "SQ003"
    account_cd = "A"

    # term 후보 + startBaseMm 형식 여러 조합
    candidates = [
        ("Y", "202312", "202512"),
        ("Y", "2023",   "2025"),
        ("A", "202312", "202512"),
        ("A", "2023",   "2025"),
        ("1", "202312", "202512"),
        ("H", "202312", "202512"),
        ("Q", "202301", "202612"),
        ("Q", "202303", "202612"),
        ("q", "202303", "202612"),
        ("y", "202312", "202512"),
        (None, "202312", "202512"),   # term 자체를 안 보냄
    ]

    for term, start, end in candidates:
        params = {
            "financeCd": finance_cd,
            "listNo": list_no,
            "accountCd": account_cd,
            "startBaseMm": start,
            "endBaseMm": end,
        }
        if term is not None:
            params["term"] = term
        try:
            err_cd, err_msg, rows = call("statisticsInfoSearch", params)
            status = f"err_cd={err_cd} err_msg={err_msg} rows={len(rows)}"
            sample = rows[0] if rows else None
            print(f"[test] term={term!r} start={start} end={end} -> {status}")
            if sample:
                print(f"       sample={json.dumps(sample, ensure_ascii=False)[:300]}")
        except Exception as e:
            print(f"[test] term={term!r} start={start} end={end} -> EXCEPTION: {e}")
        time.sleep(0.3)

if __name__ == "__main__":
    main()
