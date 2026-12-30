# COOP INSIGHT

전국 지역농협의 경영·재무정보를 조회하고 비교하기 위한 공개 웹 프로젝트입니다.

- Frontend: React + TypeScript + Vite
- Hosting / API: Cloudflare Pages + Pages Functions
- Database: Cloudflare D1
- Data source: 금융감독원 금융통계정보시스템(FISIS) Open API

> **데이터 유의사항:** 현재 화면의 일부 수치는 UI 확인을 위한 데모 데이터입니다. 실제 전국 지역농협 데이터로 오인하지 마세요. 실제 수집·분석을 시작하기 전 FISIS 회사코드, 통계표, 계정코드, 값 열, 단위 및 기간 정의를 검증해야 합니다.

## 1. GitHub에 업로드

1. GitHub에서 새 Repository를 만듭니다. 예: `coop-insight`
2. 이 프로젝트의 파일 전체를 Repository 루트에 업로드합니다. `src`, `functions`, `migrations`, `scripts`, `.github` 폴더를 포함해야 합니다.
3. `node_modules`, `dist`, `.dev.vars`, `.env` 파일은 업로드하지 않습니다. `.gitignore`에서 제외하도록 설정되어 있습니다.
4. 기본 브랜치 이름은 `main`으로 설정합니다.

로컬 Git을 사용할 경우:

```bash
git init
git add .
git commit -m "Initial COOP INSIGHT deployment"
git branch -M main
git remote add origin https://github.com/YOUR_ACCOUNT/coop-insight.git
git push -u origin main
```

## 2. Cloudflare Pages 배포

1. Cloudflare Dashboard에서 **Workers & Pages → Create → Pages → Connect to Git**으로 이동합니다.
2. GitHub 계정을 연결하고 `coop-insight` Repository를 선택합니다.
3. Build 설정을 다음과 같이 입력합니다.

| 항목 | 값 |
|---|---|
| Framework preset | Vite |
| Production branch | `main` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Root directory | `/` |

4. 저장 후 첫 배포를 실행합니다. 이후 `main`에 push할 때마다 자동 배포됩니다.

## 3. FISIS API 키 등록

API 키는 소스코드나 GitHub Repository에 넣지 않습니다.

Cloudflare Pages 프로젝트에서 **Settings → Variables and Secrets → Add**로 이동해 다음 Secret을 등록합니다.

| Name | Value |
|---|---|
| `FISIS_AUTH` | FISIS에서 발급받은 본인의 API 인증키 |
| `IMPORT_TOKEN` | 데이터 적재 API 보호용으로 직접 생성한 긴 임의 문자열 |

등록 후 재배포합니다. `FISIS_AUTH`는 Pages Function 서버에서만 사용하며 브라우저 번들에 포함되지 않습니다.

API 키 연결 확인:

- `https://YOUR-PAGES-DOMAIN/api/health`
- `https://YOUR-PAGES-DOMAIN/api/fisis?endpoint=companySearch&lang=kr`

첫 번째 주소에서 `fisisConfigured: true`가 표시되는지 확인합니다. 두 번째 주소에서 FISIS 응답 XML이 반환되는지 확인합니다. 키 오류·호출 한도·API 명세 오류는 FISIS 응답 및 발급 계정 설정을 확인해야 합니다.

## 4. Cloudflare D1 데이터베이스 연결

D1은 지역농협별 연간·분기 재무데이터를 저장할 때 사용합니다.

1. Cloudflare Dashboard → **Storage & Databases → D1 SQL Database → Create**에서 DB를 생성합니다. 예: `coop-insight-db`
2. Pages 프로젝트 → **Settings → Functions → D1 database bindings**에서 바인딩을 추가합니다.
3. Variable name / Binding name은 반드시 `DB`로 설정하고 생성한 데이터베이스를 선택합니다.
4. 아래 SQL 마이그레이션 파일을 순서대로 실행합니다.
   - `migrations/0001_init.sql`
   - `migrations/0002_metric_definitions.sql`

Wrangler CLI로 실행할 경우, 로그인 후 생성한 DB 이름에 맞춰 실행합니다.

```bash
npx wrangler login
npx wrangler d1 create coop-insight-db
npx wrangler d1 execute coop-insight-db --remote --file=migrations/0001_init.sql
npx wrangler d1 execute coop-insight-db --remote --file=migrations/0002_metric_definitions.sql
```

`wrangler d1 create` 결과의 database ID는 Wrangler 설정을 사용할 때만 `wrangler.toml.example`에 반영해 `wrangler.toml`로 복사합니다. Git 연동 Pages 배포에서는 Dashboard의 D1 binding 설정도 별도로 확인합니다.

## 5. API 경로

| 경로 | 기능 | 필요 설정 |
|---|---|---|
| `GET /api/health` | API 및 설정 상태 확인 | 없음 |
| `GET /api/fisis?endpoint=...` | FISIS API 서버 프록시 | `FISIS_AUTH` |
| `GET /api/db?kind=institutions` | 농협 기본정보 조회 | D1 `DB` |
| `GET /api/db?kind=observations` | 재무 관측치 조회 | D1 `DB` |
| `POST /api/import` | 검증된 데이터 적재 | D1 `DB`, `IMPORT_TOKEN` |

FISIS 프록시에서 허용하는 endpoint는 `companySearch`, `statisticsListSearch`, `accountListSearch`, `statisticsInfoSearch`입니다. 허용 파라미터 이외의 값은 전달하지 않습니다.

## 6. 데이터 수집과 분석 준비

`python scripts/fisis_sync.py`는 FISIS 회사 목록을 내려받고 농협 명칭 후보를 검토용으로 저장합니다. 실제 농협만 선별하려면 회사코드와 기관 유형을 확인해야 합니다.

```bash
# Python 3.10 이상 권장
# Windows PowerShell
$env:FISIS_AUTH="발급받은_API_키"
python scripts/fisis_sync.py
```

실행 결과는 `data/fisis/`에 저장됩니다. `data/`는 `.gitignore` 대상이므로 API 응답 원본이나 수집 데이터가 실수로 GitHub에 올라가지 않습니다.

실제 재무데이터 수집을 위해서는 아래 두 파일을 준비해야 합니다.

- `data/finance_codes.json`: FISIS 응답을 검토해 확정한 개별 지역농협 금융회사 코드 배열
- `data/metrics.json`: 실제 통계표 코드, 계정코드, 값 열(`value_field`), 원천 단위 매핑

예시 형식(코드와 값 열은 반드시 실제 FISIS 응답으로 확인):

```json
[
  {
    "list_no": "실제_통계표코드",
    "account_cd": "실제_계정코드",
    "value_field": "a",
    "unit": "원"
  }
]
```

```bash
python scripts/fisis_sync.py \
  --finance-codes data/finance_codes.json \
  --metrics data/metrics.json
```

응답의 계정 식별자, 기준월, 값 열 및 단위가 확인된 다음에만 적재합니다. 수집 스크립트는 원본 응답을 보존하고 `import_payload.json`을 만듭니다. D1 적재를 실행하려면:

```bash
# IMPORT_TOKEN은 Cloudflare에 등록한 값과 동일해야 합니다.
# Windows PowerShell
$env:IMPORT_TOKEN="Cloudflare에_등록한_IMPORT_TOKEN"
python scripts/fisis_sync.py --finance-codes data/finance_codes.json --metrics data/metrics.json --import-url "https://YOUR-PAGES-DOMAIN/api/import"
```

**중요:** 자동 수집 스크립트는 회사 목록 후보를 이름만으로 지역농협이라고 확정하지 않습니다. FISIS 응답의 기관 유형과 회사코드를 검토해야 합니다. 또한 통계표의 값 열과 기간·누계 정의가 확정되기 전에는 숫자를 경영지표로 사용하지 마세요.

## 7. 분석기간 기준

- 연간: 2021~2025년(최근 완료된 5개 사업연도)
- 분기: 2022~2026년(최근 5년 범위에서 API가 제공하는 분기)
- 2026년 연간 결산자료는 확정·공시 후 별도 반영

FISIS에서 실제 제공하는 기준월과 공시 시차를 확인합니다. 미공시 분기는 0으로 대체하지 않고 결측으로 둡니다.

## 8. 보안 및 운영 유의사항

- `FISIS_AUTH`, `IMPORT_TOKEN`, `.dev.vars`, `.env`는 GitHub에 올리지 않습니다.
- 실제 키를 코드, README, 화면, 브라우저 환경변수(`VITE_*`)에 입력하지 않습니다.
- `data/` 원본 파일은 기본적으로 Git에서 제외됩니다.
- 공개 사이트의 `/api/import`는 토큰 인증을 적용하지만, 토큰을 브라우저 코드에 넣지 않습니다. 관리자 PC 등 신뢰된 환경에서만 호출합니다.
- 공개 배포 전 API 호출량·FISIS 이용조건·Cloudflare D1 사용량을 확인합니다.
- 금융회사 제출자료의 정의, 결산 기준, 단위, 계정 분류가 서로 같은지 확인한 뒤 조합 간 비교를 수행합니다.

## 9. 현재 구현 범위

- 배포용 Vite/React 프런트엔드
- Cloudflare Pages Functions 기반 FISIS 프록시
- D1 스키마 및 조회·적재 API
- FISIS 회사목록/통계자료 수집 스크립트
- GitHub Actions 빌드 검사

실제 전국 지역농협의 코드 선별, FISIS 통계표·계정 매핑, 원천 데이터 수집 및 검증은 API 키와 응답 원본을 이용해 별도로 완료해야 합니다. 현재 대시보드 샘플 수치는 실데이터가 아닙니다.


## 10. 지역 농업·인구 기반 데이터 (SGIS)

지역농협의 영업기반을 보조적으로 분석하기 위해 국가데이터처 SGIS 센서스 통계를 수집합니다.

- API: SGIS 총조사 주요지표 `/stats/population.json`
- 대상 연도: 2020년, 2025년
- 지역 단위: 시군구(행정구역 코드 5자리)
- 수집 지표: 총인구, 평균연령, 노령화지수, 노년부양비, 농가 수, 농가인구, 사업체 수, 종사자 수
- D1 테이블: `regional_context_observations`
- 중복 키: 출처 + 연도 + 행정구역코드 + 지표코드

SGIS 개발자센터에서 Consumer Key / Consumer Secret을 발급받아 로컬 PowerShell 환경변수로 설정합니다. 키는 GitHub나 브라우저에 입력하지 않습니다.

```powershell
$env:SGIS_CONSUMER_KEY="발급받은 Consumer Key"
$env:SGIS_CONSUMER_SECRET="발급받은 Consumer Secret"
$env:IMPORT_TOKEN="Cloudflare IMPORT_TOKEN과 동일한 값"

# D1 스키마 적용 (wrangler.toml의 database_name 확인 후 실행)
npx wrangler d1 execute coop-insight --remote --file=migrations/0003_regional_context.sql

# SGIS 데이터 수집 및 D1 적재
python scripts/sgis_sync.py --import-url "https://YOUR-DOMAIN/api/import" --years 2020,2025
```

`wrangler.toml`의 D1 database_name이 실제 Cloudflare D1 이름과 다르면 명령의 `coop-insight`를 실제 DB 이름으로 바꿉니다. 마이그레이션을 먼저 적용한 뒤 적재 스크립트를 실행합니다. 재실행 시 동일 키는 UPSERT로 갱신되며 기존 FISIS 재무관측치는 삭제하지 않습니다.

SGIS 지역 통계는 개별 농협의 여신건전성 지표가 아닙니다. 농협의 실제 관할구역과 행정구역을 연결한 뒤 영업기반·지역소멸 위험을 설명하는 보조 변수로 사용합니다.
