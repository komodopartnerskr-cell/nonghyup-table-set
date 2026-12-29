
// worker.ts — Cloudflare Workers 진입점 (Pages Functions 통합)

interface Env {
  FISIS_AUTH?: string;
  FISIS_BASE_URL?: string;
  DB?: D1Database;
  IMPORT_TOKEN?: string;
}

// ── /api/health ──────────────────────────────
function handleHealth(env: Env): Response {
  return Response.json(
    {
      ok: true,
      service: "coop-insight-api",
      fisisConfigured: Boolean(env.FISIS_AUTH),
      databaseConfigured: Boolean(env.DB),
      timestamp: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

// ── /api/db ──────────────────────────────────
async function handleDb(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") || "institutions";
  const region = url.searchParams.get("region") || "";
  const q = url.searchParams.get("q") || "";
  const limit = Math.min(
    Math.max(Number(url.searchParams.get("limit") || 500), 1),
    2000
  );

  try {
    if (kind === "institutions") {
      const result = await env.DB!.prepare(
        `SELECT finance_cd, finance_nm, region_name, city_name, updated_at
         FROM institutions
         WHERE (? = '' OR region_name = ?)
           AND (? = '' OR finance_nm LIKE '%' || ? || '%' OR city_name LIKE '%' || ? || '%')
         ORDER BY finance_nm
         LIMIT ?`
      )
        .bind(region, region, q, q, q, limit)
        .all();

      const countResult = await env.DB!
        .prepare(
          `SELECT COUNT(*) AS total
           FROM institutions
           WHERE (? = '' OR region_name = ?)
             AND (? = '' OR finance_nm LIKE '%' || ? || '%' OR city_name LIKE '%' || ? || '%')`
        )
        .bind(region, region, q, q, q)
        .first<{ total: number }>();

      return Response.json(
        {
          data: result.results,
          count: result.results.length,
          total: countResult?.total ?? 0,
          limit,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (kind === "observations") {
      const financeCd = url.searchParams.get("financeCd") || "";
      const listNo = url.searchParams.get("listNo") || "";
      const accountCd = url.searchParams.get("accountCd") || "";

      const result = await env.DB!.prepare(
        `SELECT o.*, i.finance_nm, i.region_name
         FROM financial_observations o
         JOIN institutions i USING(finance_cd)
         WHERE (? = '' OR o.finance_cd = ?)
           AND (? = '' OR o.list_no = ?)
           AND (? = '' OR o.account_cd = ?)
         ORDER BY o.base_month DESC
         LIMIT ?`
      )
        .bind(
          financeCd,
          financeCd,
          listNo,
          listNo,
          accountCd,
          accountCd,
          limit
        )
        .all();

      const countResult = await env.DB!
        .prepare(
          `SELECT COUNT(*) AS total
           FROM financial_observations o
           JOIN institutions i USING(finance_cd)
           WHERE (? = '' OR o.finance_cd = ?)
             AND (? = '' OR o.list_no = ?)
             AND (? = '' OR o.account_cd = ?)`
        )
        .bind(
          financeCd,
          financeCd,
          listNo,
          listNo,
          accountCd,
          accountCd
        )
        .first<{ total: number }>();

      return Response.json(
        {
          data: result.results,
          count: result.results.length,
          total: countResult?.total ?? 0,
          limit,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    return Response.json(
      { error: "kind must be institutions or observations" },
      { status: 400 }
    );
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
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

async function handleFisis(request: Request, env: Env): Promise<Response> {
  const incoming = new URL(request.url);
  const endpoint = incoming.searchParams.get("endpoint") || "";

  if (!ALLOWED_ENDPOINTS.has(endpoint)) {
    return Response.json(
      { error: "지원하지 않는 FISIS API endpoint입니다." },
      { status: 400 }
    );
  }

  if (!env.FISIS_AUTH) {
    return Response.json(
      { error: "Cloudflare Secret FISIS_AUTH가 설정되지 않았습니다." },
      { status: 503 }
    );
  }

  const base = (
    env.FISIS_BASE_URL || "https://fisis.fss.or.kr/openapi"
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

    const body = await response.text();

    return new Response(body, {
      status: response.status,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return Response.json(
      { error: "FISIS 서버에 연결하지 못했습니다." },
      { status: 502 }
    );
  }
}

// ── /api/import ──────────────────────────────
interface Institution {
  finance_cd: string;
  finance_nm: string;
  sector_cd?: string;
  sector_nm?: string;
  address?: string;
  region_name?: string;
  city_name?: string;
}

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

async function handleImport(
  request: Request,
  env: Env
): Promise<Response> {
  if (
    !env.IMPORT_TOKEN ||
    request.headers.get("Authorization") !== `Bearer ${env.IMPORT_TOKEN}`
  ) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: {
    institutions?: Institution[];
    observations?: Observation[];
  };

  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const statements: D1PreparedStatement[] = [];

  for (const x of payload.institutions || []) {
    if (!x.finance_cd || !x.finance_nm) continue;

    statements.push(
      env.DB!.prepare(
        `INSERT INTO institutions
         (finance_cd,finance_nm,sector_cd,sector_nm,address,region_name,city_name)
         VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(finance_cd) DO UPDATE SET
           finance_nm=excluded.finance_nm,
           sector_cd=excluded.sector_cd,
           sector_nm=excluded.sector_nm,
           address=excluded.address,
           region_name=excluded.region_name,
           city_name=excluded.city_name,
           updated_at=CURRENT_TIMESTAMP`
      ).bind(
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
      env.DB!.prepare(
        `INSERT INTO financial_observations
         (finance_cd,list_no,account_cd,term,base_month,value,raw_value,unit,source_payload)
         VALUES(?,?,?,?,?,?,?,?,?)
         ON CONFLICT(finance_cd,list_no,account_cd,term,base_month) DO UPDATE SET
           value=excluded.value,
           raw_value=excluded.raw_value,
           unit=excluded.unit,
           source_payload=excluded.source_payload,
           fetched_at=CURRENT_TIMESTAMP`
      ).bind(
        x.finance_cd,
        x.list_no,
        x.account_cd,
        x.term,
        x.base_month,
        x.value ?? null,
        x.raw_value || null,
        x.unit || null,
        x.source_payload || null
      )
    );
  }

  // 100개 단위 배치 실행
  for (let i = 0; i < statements.length; i += 100) {
    await env.DB!.batch(statements.slice(i, i + 100));
  }

  return Response.json({
    ok: true,
    institutions: (payload.institutions || []).length,
    observations: (payload.observations || []).length,
  });
}

// ── 라우터 ───────────────────────────────────
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health" && request.method === "GET") {
      return handleHealth(env);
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
