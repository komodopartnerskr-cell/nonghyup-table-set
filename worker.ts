interface Env {
  FISIS_AUTH?: string;
  FISIS_BASE_URL?: string;
  DB?: D1Database;
  IMPORT_TOKEN?: string;
}

interface Institution {
  finance_cd: string;
  finance_nm: string;
  sector_cd?: string;
  sector_nm?: string;
  address?: string;
  region_name?: string;
  city_name?: string;
}

interface RegionalIndicator { source:string; year:number; adm_cd:string; adm_nm:string; metric_key:string; metric_value?:number|null; unit?:string; }

interface Coordinate { finance_cd:string; latitude:number; longitude:number; matched_address?:string; provider?:string; }

interface Observation {
  finance_cd: string;
  list_no: string;
  account_cd: string;
  term: "Y" | "Q" | "H";
  base_month: string;
  value?: number | null;
  raw_value?: string;
  unit?: string;
  source_payload?: string;
}

const NO_CACHE = { "Cache-Control": "no-store" };
const CACHE_TTL = 604800; // 24시간 (필요시 3600 = 1시간 등으로 변경)

// ── Cloudflare Cache API 헬퍼 ────────────────
async function cachedJson(
  request: Request,
  ctx: ExecutionContext,
  ttlSeconds: number,
  loader: () => Promise<Response>
): Promise<Response> {
  const cache = caches.default;
  const cacheKey = new Request(request.url, { method: "GET" });

  // 1. 캐시에 있으면 D1 조회 없이 즉시 반환 (D1 읽기 0회)
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  // 2. 캐시에 없을 때만 D1 조회
  const res = await loader();

  // 3. 정상(200) 응답만 캐시에 저장 (에러 응답은 캐시 안 함)
  if (res.status === 200) {
    const response = new Response(res.body, {
      status: res.status,
      headers: {
        ...Object.fromEntries(res.headers.entries()),
        "Cache-Control": `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}`,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  }

  return res;
}

// ── 단위 보정 헬퍼 ───────────────────────────
const WON_LIST_NOS = new Set(["SQ003", "SQ004", "SQ005"]);

function normalizeUnit(listNo: string, unit?: string | null): string | null {
  if (WON_LIST_NOS.has(listNo) && unit === "천원") {
    return "원";
  }
  return unit ?? null;
}

// ── 공통 오류 처리 ───────────────────────────
function errorResponse(message: string, status = 500): Response {
  return Response.json({ error: message }, {
    status,
    headers: NO_CACHE,
  });
}

// ── /api/health ──────────────────────────────
function handleHealth(env: Env): Response {
  return Response.json({
    ok: true,
    service: "coop-insight-api",
    fisisConfigured: Boolean(env.FISIS_AUTH),
    databaseConfigured: Boolean(env.DB),
    timestamp: new Date().toISOString(),
  }, { headers: NO_CACHE });
}

// ── /api/dashboard ───────────────────────────
async function handleDashboard(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  return cachedJson(request, ctx, CACHE_TTL, async () => {
    try {
      const [institutions, latestMetrics, months] = await Promise.all([
        env.DB!.prepare(`
          SELECT finance_cd, finance_nm, address, region_name, city_name
          FROM institutions
          ORDER BY finance_nm
        `).all(),

        env.DB!.prepare(`
          WITH ranked AS (
            SELECT
              finance_cd,
              list_no,
              account_cd,
              term,
              base_month,
              value,
              raw_value,
              unit,
              ROW_NUMBER() OVER (
                PARTITION BY finance_cd, list_no, account_cd
                ORDER BY base_month DESC,
                         CASE term WHEN 'Y' THEN 3 WHEN 'H' THEN 2 WHEN 'Q' THEN 1 ELSE 0 END DESC
              ) AS rn
            FROM financial_observations
          )
          SELECT
            finance_cd,
            list_no,
            account_cd,
            term,
            base_month,
            value,
            raw_value,
            unit
          FROM ranked
          WHERE rn = 1
        `).all(),

        env.DB!.prepare(`
          SELECT DISTINCT base_month
          FROM financial_observations
          ORDER BY base_month
        `).all(),
      ]);

      const metricMap = new Map<string, Record<string, unknown>>();

      for (const item of latestMetrics.results as any[]) {
        if (!metricMap.has(item.finance_cd)) {
          metricMap.set(item.finance_cd, {});
        }

        const metrics = metricMap.get(item.finance_cd)!;
        const key = `${item.list_no}:${item.account_cd}`;

        metrics[key] = {
          value: item.value == null ? null : Number(item.value),
          base_month: item.base_month,
          term: item.term,
          raw_value: item.raw_value,
          unit: normalizeUnit(item.list_no, item.unit),
        };
      }

      const rows = (institutions.results as any[]).map((item) => ({
        finance_cd: item.finance_cd,
        finance_nm: item.finance_nm,
        address: item.address || "",
        region_name: item.region_name || "",
        city_name: item.city_name || "",
        metrics: metricMap.get(item.finance_cd) || {},
      }));

      const baseMonths = (months.results as any[])
        .map((item) => item.base_month)
        .filter(Boolean);

      return Response.json({
        institutions: rows,
        base_months: baseMonths,
        count: rows.length,
      });
    } catch (e) {
      return errorResponse(String(e));
    }
  });
}

// ── /api/institution ─────────────────────────
async function handleInstitution(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const url = new URL(request.url);
  const financeCd = url.searchParams.get("finance_cd") || "";

  if (!financeCd) {
    return errorResponse("finance_cd is required", 400);
  }

  return cachedJson(request, ctx, CACHE_TTL, async () => {
    try {
      const institution = await env.DB!.prepare(`
        SELECT finance_cd, finance_nm, address, region_name, city_name
        FROM institutions
        WHERE finance_cd = ?
      `).bind(financeCd).first();

      if (!institution) {
        return errorResponse("Institution not found", 404);
      }

      const observations = await env.DB!.prepare(`
        SELECT
          list_no,
          account_cd,
          term,
          base_month,
          value,
          raw_value,
          unit
        FROM financial_observations
        WHERE finance_cd = ?
        ORDER BY base_month ASC, list_no, account_cd
      `).bind(financeCd).all();

      const normalized = (observations.results as any[]).map((item) => ({
        ...item,
        unit: normalizeUnit(item.list_no, item.unit),
      }));

      return Response.json({
        institution,
        observations: normalized,
        count: normalized.length,
      });
    } catch (e) {
      return errorResponse(String(e));
    }
  });
}

// ── /api/db ──────────────────────────────────
async function handleDb(
  request: Request,
  env: Env
): Promise<Response> {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") || "institutions";
  const region = url.searchParams.get("region") || "";
  const q = url.searchParams.get("q") || "";
  const limit = Math.min(
    Math.max(Number(url.searchParams.get("limit") || 500), 1),
    10000
  );

  try {
    if (kind === "institutions") {
      const filter = `
        WHERE (? = '' OR region_name = ?)
          AND (
            ? = ''
            OR finance_nm LIKE '%' || ? || '%'
            OR city_name LIKE '%' || ? || '%'
          )
      `;

      const [result, countResult] = await Promise.all([
        env.DB!.prepare(`
          SELECT finance_cd, finance_nm, address, region_name, city_name, updated_at
          FROM institutions
          ${filter}
          ORDER BY finance_nm
          LIMIT ?
        `).bind(region, region, q, q, q, limit).all(),

        env.DB!.prepare(`
          SELECT COUNT(*) AS total
          FROM institutions
          ${filter}
        `).bind(region, region, q, q, q)
          .first<{ total: number }>(),
      ]);

      return Response.json({
        data: result.results,
        count: result.results.length,
        total: countResult?.total ?? 0,
        limit,
      }, { headers: NO_CACHE });
    }

    if (kind === "coordinates") {
      const result = await env.DB!.prepare(`SELECT i.finance_cd,i.finance_nm,i.address,c.latitude,c.longitude,c.matched_address,c.provider,c.geocoded_at FROM institution_coordinates c JOIN institutions i ON i.finance_cd=c.finance_cd ORDER BY i.finance_nm LIMIT ?`).bind(limit).all();
      return Response.json({data:result.results,count:result.results.length},{headers:NO_CACHE});
    }

    if (kind === "regionalIndicators") {
      const year = Number(url.searchParams.get("year") || 0);
      const source = url.searchParams.get("source") || "";
      const metricKey = url.searchParams.get("metricKey") || "";
      const result = await env.DB!.prepare(`
        SELECT source,year,adm_cd,adm_nm,metric_key,metric_value,unit,fetched_at
        FROM regional_context_observations
        WHERE (? = 0 OR year = ?) AND (? = '' OR source = ?) AND (? = '' OR metric_key = ?)
        ORDER BY year DESC,adm_cd,metric_key LIMIT ?
      `).bind(year,year,source,source,metricKey,metricKey,limit).all();
      return Response.json({data:result.results,count:result.results.length},{headers:NO_CACHE});
    }

    if (kind === "observations") {
      const financeCd = url.searchParams.get("financeCd") || "";
      const listNo = url.searchParams.get("listNo") || "";
      const accountCd = url.searchParams.get("accountCd") || "";

      const filter = `
        WHERE (? = '' OR finance_cd = ?)
          AND (? = '' OR list_no = ?)
          AND (? = '' OR account_cd = ?)
      `;

      const [result, countResult] = await Promise.all([
        env.DB!.prepare(`
          SELECT *
          FROM financial_observations
          ${filter}
          ORDER BY base_month DESC
          LIMIT ?
        `).bind(
          financeCd, financeCd,
          listNo, listNo,
          accountCd, accountCd,
          limit
        ).all(),

        env.DB!.prepare(`
          SELECT COUNT(*) AS total
          FROM financial_observations
          ${filter}
        `).bind(
          financeCd, financeCd,
          listNo, listNo,
          accountCd, accountCd
        ).first<{ total: number }>(),
      ]);

      const normalized = (result.results as any[]).map((item) => ({
        ...item,
        unit: normalizeUnit(item.list_no, item.unit),
      }));

      return Response.json({
        data: normalized,
        count: normalized.length,
        total: countResult?.total ?? 0,
        limit,
      }, { headers: NO_CACHE });
    }

    return errorResponse(
      "kind must be institutions or observations",
      400
    );

  } catch (e) {
    return errorResponse(String(e));
  }
}

// ── /api/fisis ───────────────────────────────
const ALLOWED_ENDPOINTS = new Set([
  "companySearch",
  "statisticsListSearch",
  "accountListSearch",
  "statisticsInfoSearch",
]);

const ALLOWED_PARAMS = new Set([
  "lang",
  "financeCd",
  "financeNm",
  "listNo",
  "accountCd",
  "term",
  "startBaseMm",
  "endBaseMm",
  "pageNo",
  "pageCount",
]);

async function handleFisis(
  request: Request,
  env: Env
): Promise<Response> {
  const incoming = new URL(request.url);
  const endpoint = incoming.searchParams.get("endpoint") || "";

  if (!ALLOWED_ENDPOINTS.has(endpoint)) {
    return errorResponse(
      "지원하지 않는 FISIS API endpoint입니다.",
      400
    );
  }

  if (!env.FISIS_AUTH) {
    return errorResponse(
      "Cloudflare Secret FISIS_AUTH가 설정되지 않았습니다.",
      503
    );
  }

  const base = (
    env.FISIS_BASE_URL ||
    "https://fisis.fss.or.kr/openapi"
  ).replace(/\/$/, "");

  const upstream = new URL(`${base}/${endpoint}.xml`);
  upstream.searchParams.set("auth", env.FISIS_AUTH);

  for (const [key, value] of incoming.searchParams.entries()) {
    if (key !== "endpoint" && ALLOWED_PARAMS.has(key)) {
      upstream.searchParams.set(key, value);
    }
  }

  try {
    const response = await fetch(upstream.toString(), {
      headers: { Accept: "application/xml,text/xml" },
    });

    return new Response(await response.text(), {
      status: response.status,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        ...NO_CACHE,
        "X-Content-Type-Options": "nosniff",
      },
    });

  } catch {
    return errorResponse(
      "FISIS 서버에 연결하지 못했습니다.",
      502
    );
  }
}

// ── /api/import ──────────────────────────────
async function handleImport(
  request: Request,
  env: Env
): Promise<Response> {
  if (
    !env.IMPORT_TOKEN ||
    request.headers.get("Authorization") !==
      `Bearer ${env.IMPORT_TOKEN}`
  ) {
    return errorResponse("Unauthorized", 401);
  }

  let payload: {
    institutions?: Institution[];
    observations?: Observation[];
    regionalIndicators?: RegionalIndicator[];
  };

  try {
    payload = await request.json();
  } catch {
    return errorResponse("Invalid JSON", 400);
  }

  const statements: D1PreparedStatement[] = [];

  for (const x of payload.institutions || []) {
    if (!x.finance_cd || !x.finance_nm) continue;

    statements.push(
      env.DB!.prepare(`
        INSERT INTO institutions (
          finance_cd,
          finance_nm,
          sector_cd,
          sector_nm,
          address,
          region_name,
          city_name
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(finance_cd) DO UPDATE SET
          finance_nm = excluded.finance_nm,
          sector_cd = excluded.sector_cd,
          sector_nm = excluded.sector_nm,
          address = COALESCE(excluded.address, institutions.address),
          region_name = COALESCE(excluded.region_name, institutions.region_name),
          city_name = COALESCE(excluded.city_name, institutions.city_name),
          updated_at = CURRENT_TIMESTAMP
      `).bind(
        x.finance_cd,
        x.finance_nm,
        x.sector_cd || null,
        x.sector_nm || null,
        x.address || null,
        x.region_name || null,
        x.city_name || null
      )
    );
  }

  for (const x of payload.observations || []) {
    if (
      !x.finance_cd ||
      !x.list_no ||
      !x.account_cd ||
      !x.base_month ||
      !["Y", "Q", "H"].includes(x.term)
    ) {
      continue;
    }

    statements.push(
      env.DB!.prepare(`
        INSERT INTO financial_observations (
          finance_cd,
          list_no,
          account_cd,
          term,
          base_month,
          value,
          raw_value,
          unit,
          source_payload
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (
          finance_cd,
          list_no,
          account_cd,
          term,
          base_month
        ) DO UPDATE SET
          value = excluded.value,
          raw_value = excluded.raw_value,
          unit = excluded.unit,
          source_payload = excluded.source_payload,
          fetched_at = CURRENT_TIMESTAMP
      `).bind(
        x.finance_cd,
        x.list_no,
        x.account_cd,
        x.term,
        x.base_month,
        x.value ?? null,
        x.raw_value || null,
        normalizeUnit(x.list_no, x.unit),
        x.source_payload || null
      )
    );
  }

  for (const x of payload.coordinates || []) {
    if (!x.finance_cd || !Number.isFinite(x.latitude) || !Number.isFinite(x.longitude)) continue;
    if (x.latitude < 32.5 || x.latitude > 39.5 || x.longitude < 124 || x.longitude > 132) continue;
    statements.push(env.DB!.prepare(`
      INSERT INTO institution_coordinates(finance_cd,latitude,longitude,matched_address,provider)
      VALUES(?,?,?,?,?) ON CONFLICT(finance_cd) DO UPDATE SET
      latitude=excluded.latitude,longitude=excluded.longitude,matched_address=excluded.matched_address,provider=excluded.provider,geocoded_at=CURRENT_TIMESTAMP
    `).bind(x.finance_cd,x.latitude,x.longitude,x.matched_address||null,x.provider||'KAKAO'));
  }

  for (const x of payload.regionalIndicators || []) {
    if (!x.source || !x.year || !x.adm_cd || !x.metric_key) continue;
    statements.push(env.DB!.prepare(`
      INSERT INTO regional_context_observations(source,year,adm_cd,adm_nm,metric_key,metric_value,unit)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(source,year,adm_cd,metric_key) DO UPDATE SET
      adm_nm=excluded.adm_nm,metric_value=excluded.metric_value,unit=excluded.unit,fetched_at=CURRENT_TIMESTAMP
    `).bind(x.source,x.year,x.adm_cd,x.adm_nm,x.metric_key,x.metric_value??null,x.unit||null));
  }

  try {
    for (let i = 0; i < statements.length; i += 100) {
      await env.DB!.batch(statements.slice(i, i + 100));
    }

    return Response.json({
      ok: true,
      institutions: (payload.institutions || []).length,
      observations: (payload.observations || []).length,
      regionalIndicators: (payload.regionalIndicators || []).length,
      statements: statements.length,
    }, { headers: NO_CACHE });

  } catch (e) {
    return errorResponse(String(e));
  }
}

// ── 라우터 ───────────────────────────────────
export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
        },
      });
    }

    if (path === "/api/health" && request.method === "GET") {
      return handleHealth(env);
    }

    if (path === "/api/dashboard" && request.method === "GET") {
      return handleDashboard(request, env, ctx);
    }

    if (path === "/api/institution" && request.method === "GET") {
      return handleInstitution(request, env, ctx);
    }

    if (path === "/api/db" && request.method === "GET") {
      return handleDb(request, env);
    }

    if (path === "/api/fisis" && request.method === "GET") {
      return handleFisis(request, env);
    }

    if (path === "/api/import" && request.method === "POST") {
      return handleImport(request, env);
    }

    return new Response("Not Found", { status: 404 });
  },
};
