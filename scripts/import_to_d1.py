#!/usr/bin/env python3
"""Merge 17 regional artifacts and POST to /api/import (D1)."""
import json, os, sys, time, urllib.request
from pathlib import Path

API = os.getenv("API_BASE_URL", "").rstrip("/")
TOKEN = os.getenv("IMPORT_TOKEN", "")
if not API or not TOKEN:
    print("ERROR: API_BASE_URL or IMPORT_TOKEN missing", file=sys.stderr)
    sys.exit(1)

def post_import(payload: dict) -> dict:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        f"{API}/api/import",
        data=data,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {TOKEN}",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                          "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read())

def main():
    artifacts = Path("artifacts")
    if not artifacts.exists():
        print("ERROR: artifacts folder not found", file=sys.stderr)
        sys.exit(1)

    all_observations = []
    seen_obs = set()
    institutions_by_cd = {}

    for region_dir in sorted(artifacts.iterdir()):
        if not region_dir.is_dir():
            continue

        # observations merge (dedupe by natural key)
        obs_file = region_dir / "observations.json"
        if obs_file.exists():
            try:
                obs = json.loads(obs_file.read_text(encoding="utf-8"))
                added = 0
                for o in obs:
                    key = (o.get("finance_cd"), o.get("list_no"), o.get("account_cd"),
                           o.get("term"), o.get("base_month"))
                    if key in seen_obs or not all(key):
                        continue
                    seen_obs.add(key)
                    all_observations.append(o)
                    added += 1
                print(f"{region_dir.name}: +{added} obs (running total {len(all_observations)})")
            except Exception as e:
                print(f"{region_dir.name}: obs parse error: {e}")

        # institutions (from nonghyup_candidates_review.json)
        cand_file = region_dir / "nonghyup_candidates_review.json"
        if cand_file.exists():
            try:
                cands = json.loads(cand_file.read_text(encoding="utf-8"))
                for c in cands:
                    cd = c.get("finance_cd")
                    if not cd or cd in institutions_by_cd:
                        continue
                    fp = c.get("finance_path") or ""
                    parts = fp.split("/")
                    region_name = ""
                    if len(parts) >= 2:
                        rp = parts[1]
                        if "(" in rp and ")" in rp:
                            region_name = rp.split("(")[1].split(")")[0]
                        else:
                            region_name = rp
                    institutions_by_cd[cd] = {
                        "finance_cd": cd,
                        "finance_nm": c.get("finance_nm") or "",
                        "sector_cd": "Q",
                        "sector_nm": "농업협동조합",
                        "address": "",
                        "region_name": region_name,
                        "city_name": "",
                    }
            except Exception as e:
                print(f"{region_dir.name}: institution parse error: {e}")

    institutions = list(institutions_by_cd.values())
    print(f"\nTotal institutions: {len(institutions)}, observations: {len(all_observations)}")

    if not institutions and not all_observations:
        print("Nothing to import. Aborting.")
        sys.exit(1)

    # 1) institutions
    if institutions:
        try:
            result = post_import({"institutions": institutions, "observations": []})
            print(f"Institutions import: {result}")
        except Exception as e:
            print(f"Institutions import FAILED: {e}")

    # 2) observations (batches of 500)
    BATCH = 500
    total_batches = (len(all_observations) + BATCH - 1) // BATCH
    for i in range(0, len(all_observations), BATCH):
        batch = all_observations[i:i+BATCH]
        idx = i // BATCH + 1
        try:
            result = post_import({"institutions": [], "observations": batch})
            print(f"Obs batch {idx}/{total_batches}: {result}")
        except Exception as e:
            print(f"Obs batch {idx} FAILED: {e}")
            time.sleep(3)
            try:
                result = post_import({"institutions": [], "observations": batch})
                print(f"Obs batch {idx} (retry): {result}")
            except Exception as e2:
                print(f"Obs batch {idx} FAILED again: {e2}")
                print("Aborting on repeated failure.")
                sys.exit(1)

    print("\nImport done.")

if __name__ == "__main__":
    try: main()
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr); sys.exit(1)
