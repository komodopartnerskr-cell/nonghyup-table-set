interface Env {
  FISIS_AUTH?: string;
  FISIS_BASE_URL?: string;
}

const ALLOWED_ENDPOINTS = new Set([
  "companySearch",
  "statisticsListSearch",
  "accountListSearch",
  "statisticsInfoSearch",
]);

const ALLOWED_PARAMS = new Set([
  "lang", "financeCd", "financeNm", "listNo", "accountCd", "term",
  "startBaseMm", "endBaseMm", "pageNo", "pageCount",
]);

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const incoming = new URL(request.url);
  const endpoint = incoming.searchParams.get("endpoint") || "";

  if (!ALLOWED_ENDPOINTS.has(endpoint)) {
    return Response.json({ error: "지원하지 않는 FISIS API endpoint입니다." }, { status: 400 });
  }
  if (!env.FISIS_AUTH) {
    return Response.json({ error: "Cloudflare Secret FISIS_AUTH가 설정되지 않았습니다." }, { status: 503 });
  }

  const base = (env.FISIS_BASE_URL || "https://fisis.fss.or.kr/openapi").replace(/\/$/, "");
  const upstream = new URL(`${base}/${endpoint}.xml`);
  upstream.searchParams.set("auth", env.FISIS_AUTH);

  for (const [key, value] of incoming.searchParams.entries()) {
    if (key !== "endpoint" && ALLOWED_PARAMS.has(key)) upstream.searchParams.set(key, value);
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
    return Response.json({ error: "FISIS 서버에 연결하지 못했습니다." }, { status: 502 });
  }
};
