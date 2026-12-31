#!/usr/bin/env python3
"""Import individually verified missing cooperative head-office addresses into D1.

Only listed finance_cd values are considered. Existing non-empty addresses are
never overwritten, and finance_nm must match the expected name.
"""
import json, os, sys, urllib.request, urllib.error
from pathlib import Path

API = os.getenv("API_BASE_URL", "https://nonghyup-table-set.komodopartnerskr.workers.dev").rstrip("/")
TOKEN = os.getenv("IMPORT_TOKEN", "")
HEADERS = {"User-Agent": "NH-Insight-Manual-Address-Importer/1.0"}

# Addresses cross-checked against NH Hanaro's official cooperative directory,
# cooperative official websites, or municipal public institution listings.
# source_url is retained in the report for traceability.
VERIFIED = [
    {"finance_cd":"0010027100090","finance_nm":"강서농협","address":"서울특별시 강서구 금낭화로 127","source_url":"https://kangsnh.nonghyup.com/"},
    {"finance_cd":"0010027100104","finance_nm":"경서농협","address":"서울특별시 양천구 신월로 313","source_url":"https://bhwizard.nonghyup.com/kyungseo/58175/subview.do"},
    {"finance_cd":"0010027241083","finance_nm":"고촌농협","address":"경기도 김포시 고촌읍 김포대로 341","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0003&categoryId=64&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027625085","finance_nm":"관산농협","address":"전라남도 장흥군 관산읍 관산로 74","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0006&categoryId=67&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027833088","finance_nm":"금오농협","address":"경상남도 하동군 양보면 진양로 739","source_url":"https://www.nhhanaro.co.kr/nahh_70095.do?boardId=1&categoryDepth=&categoryId=&id=nahh001_010200000000"},
    {"finance_cd":"0010027721048","finance_nm":"내남농협","address":"경상북도 경주시 내남면 이조중앙길 17","source_url":"https://www.nhhanaro.co.kr/nahh_70095.do?boardId=1&categoryDepth=0005&categoryId=18&id=nahh001_010200000000"},
    {"finance_cd":"0010027405032","finance_nm":"대청농협","address":"충청북도 옥천군 안내면 현리3길 7-1","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0010&categoryId=71&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027721107","finance_nm":"동경주농협","address":"경상북도 경주시 양북면 경감로 2454","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0005&categoryId=66&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027172569","finance_nm":"동해삼척태백축협","address":"강원특별자치도 삼척시 중앙로 217","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0002&categoryId=63&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027807083","finance_nm":"부곡농협","address":"경상남도 창녕군 부곡면 부곡로 43","source_url":"https://bugok.nonghyup.com/user/indexSub.do?codyMenuSeq=23623044&menuUIType=sub&siteId=bugok"},
    {"finance_cd":"0010027455037","finance_nm":"세종중앙농협","address":"세종특별자치시 연기면 당산로 111","source_url":"https://sjc.nonghyup.com/sjc/78905/subview.do"},
    {"finance_cd":"0010027721118","finance_nm":"양남농협","address":"경상북도 경주시 양남면 하서중앙길 39-2","source_url":"https://www.nhhanaro.co.kr/nahh_70095.do?boardId=1&categoryDepth=&categoryId=&id=nahh001_010200000000"},
    {"finance_cd":"0010027807050","finance_nm":"영산농협","address":"경상남도 창녕군 영산면 영산중앙길 13","source_url":"https://kbank.org/store/view.asp?SEQ=2789388"},
    {"finance_cd":"0010027475815","finance_nm":"예산능금농협","address":"충청남도 예산군 예산읍 충서로 860","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0009&categoryId=70&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027174075","finance_nm":"예산축협","address":"충청남도 예산군 예산읍 군청로 88","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0009&categoryId=70&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027625074","finance_nm":"용산농협","address":"전라남도 장흥군 용산면 용안로 11","source_url":"https://www.nhhanaro.co.kr/nahh_70095.do?boardId=1&categoryDepth=0006&categoryId=19&id=nahh001_010200000000"},
    {"finance_cd":"0010027743150","finance_nm":"은척농협","address":"경상북도 상주시 은척면 성주로 754","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0005&categoryId=66&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027705091","finance_nm":"의성중부농협","address":"경상북도 의성군 봉양면 도리원1길 57","source_url":"https://usc.go.kr/ko/page.do?mnu_uid=2119"},
    {"finance_cd":"0010027175074","finance_nm":"익산군산축협","address":"전북특별자치도 익산시 인북로 288","source_url":"https://nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0007&categoryId=68&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027221087","finance_nm":"중부농협","address":"경기도 광주시 남한산성면 회안대로 1426","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0003&categoryId=64&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027485818","finance_nm":"천안배농협","address":"충청남도 천안시 서북구 성환읍 연암율금로 508","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0009&categoryId=70&id=nahh007_010200000000&page=1"},
    {"finance_cd":"0010027601030","finance_nm":"평동농협","address":"광주광역시 광산구 평동로800번길 16","source_url":"https://www.nhhanaro.co.kr/nahh_70095.do?boardId=1&categoryDepth=&categoryId=&id=nahh001_010200000000"},
    {"finance_cd":"0010027743172","finance_nm":"함창농협","address":"경상북도 상주시 함창읍 함창시장1길 10","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0005&categoryId=66&id=nahh007_010200000000&page=1"},

    {"finance_cd":"0010027235811","finance_nm":"동경기인삼농협","address":"경기도 이천시 서이천로 952","source_url":"https://kginsam.nonghyup.com/kginsam/94671/subview.do"},
    {"finance_cd":"0010027207814","finance_nm":"수원원예농협","address":"경기도 수원시 권선구 세권로 243","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&id=nahh007_010200000000&siteId=nahh007"},
    {"finance_cd":"0010027817848","finance_nm":"영남원예농협","address":"경상남도 김해시 호계로 293","source_url":"https://www.saramin.co.kr/zf_user/company-info/view/csn/QmU3NmxkdXptZG11UUxzb3Nma2kzUT09/company_nm/%EC%98%81%EB%82%A8%EC%9B%90%EC%98%88%EB%86%8D%EC%97%85%ED%98%91%EB%8F%99%EC%A1%B0%ED%95%A9"},
    {"finance_cd":"0010027603021","finance_nm":"월산농협","address":"전라남도 담양군 월산면 도개안길 69-15","source_url":"https://mapcarta.com/ko/W623631952"},
    {"finance_cd":"0010027613068","finance_nm":"율촌농협","address":"전라남도 여수시 율촌면 율촌로 100-4","source_url":"https://www.yeosu.go.kr/contents/8907/bank_list_202204.pdf"},
    {"finance_cd":"0010027463038","finance_nm":"장암농협","address":"충청남도 부여군 장암면 장암로 14","source_url":"https://jangam.nonghyup.com/user/indexSub.do?codyMenuSeq=5769756&siteId=jangam"},
    {"finance_cd":"0010027755041","finance_nm":"평해농협","address":"경상북도 울진군 평해읍 평해로 83","source_url":"https://www.114.co.kr/search/detail?comp_id=5100310&comp_tp_cd=TEL&upjong_cd=761006"},
    {"finance_cd":"0010027471095","finance_nm":"화성농협","address":"충청남도 청양군 화성면 무한로 125-3","source_url":"https://www.nhhanaro.co.kr/nahh_70350.do?boardId=1&categoryDepth=0009&categoryId=70&id=nahh007_010200000000&page=1"},

    {"finance_cd":"0010027805014","finance_nm":"대산농협","address":"경상남도 창원시 의창구 대산면 주남로 561","source_url":"https://www.nhhanaro.co.kr/nahh_70095.do?boardId=1&id=nahh001_010200000000"},
    {"finance_cd":"0010027821016","finance_nm":"대산농협","address":"경상남도 함안군 대산면 대산중앙로 181","source_url":"https://www.nhhanaro.co.kr/nahh_70095.do?boardId=1&id=nahh001_010200000000"},
    {"finance_cd":"0010027481113","finance_nm":"송악농협","address":"충청남도 아산시 송악면 송악로 798","source_url":"https://www.nhhanaro.co.kr/nahh_70095.do?boardId=1&id=nahh001_010200000000"},
]

def get_institutions():
    req = urllib.request.Request(API + "/api/db?kind=institutions&limit=10000", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as response:
        data = json.loads(response.read().decode("utf-8"))
    return data.get("data") or []

def main():
    if not TOKEN:
        raise RuntimeError("IMPORT_TOKEN Secret이 없습니다.")
    rows = get_institutions()
    by_cd = {str(x.get("finance_cd")): x for x in rows}
    ready, skipped = [], []
    for item in VERIFIED:
        current = by_cd.get(item["finance_cd"])
        if not current:
            skipped.append({**item, "reason":"D1에서 finance_cd를 찾지 못함"})
        elif (current.get("finance_nm") or "").strip() != item["finance_nm"]:
            skipped.append({**item, "reason":f"기관명 불일치: {current.get('finance_nm')}"})
        elif (current.get("address") or "").strip():
            skipped.append({**item, "reason":f"기존 주소 존재: {current.get('address')}"})
        else:
            ready.append(item)
    print(f"[CHECK] 검증 주소 {len(VERIFIED)} / D1 반영 가능 {len(ready)} / 보류 {len(skipped)}")
    Path("manual-office-output").mkdir(exist_ok=True)
    Path("manual-office-output/review.json").write_text(json.dumps({"ready":ready,"skipped":skipped},ensure_ascii=False,indent=2),encoding="utf-8")
    if not ready:
        print("[INFO] 반영 대상이 없습니다.")
        return
    payload = {"institutions":[{"finance_cd":x["finance_cd"],"finance_nm":x["finance_nm"],"address":x["address"]} for x in ready],"observations":[]}
    req = urllib.request.Request(API+"/api/import",data=json.dumps(payload,ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type":"application/json","Authorization":f"Bearer {TOKEN}",**HEADERS},method="POST")
    try:
        with urllib.request.urlopen(req,timeout=180) as response:
            body=response.read().decode("utf-8",errors="replace")
            result=json.loads(body)
            print(f"[HTTP] {response.status}")
            print(f"[D1] {body}")
            if response.status != 200 or not result.get("ok"):
                raise RuntimeError("D1 반영 성공 여부를 확인할 수 없습니다.")
    except urllib.error.HTTPError as exc:
        body=exc.read().decode("utf-8",errors="replace")
        print(f"[HTTP ERROR] {exc.code}: {body[:2000]}")
        raise

if __name__=="__main__":
    try: main()
    except Exception as exc:
        print(f"[ERROR] {exc}",file=sys.stderr);sys.exit(1)
