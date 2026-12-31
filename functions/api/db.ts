interface Env { DB: D1Database }
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") || "institutions";
  const region = url.searchParams.get("region");
  const q = url.searchParams.get("q") || "";
  const limit = Math.min(Number(url.searchParams.get("limit") || 500), 10000);
  try {
    if (kind === "institutions") {
      const result = await env.DB.prepare(
        `SELECT finance_cd, finance_nm, address, region_name, city_name, updated_at
         FROM institutions
         WHERE (? = '' OR region_name = ?)
           AND (? = '' OR finance_nm LIKE '%' || ? || '%' OR city_name LIKE '%' || ? || '%')
         ORDER BY finance_nm LIMIT ?`
      ).bind(region || "", region || "", q, q, q, limit).all();
      return Response.json({ data: result.results, count: result.results.length });
    }
    if (kind === "regionalIndicators") {
      const year = Number(url.searchParams.get("year") || 0);
      const source = url.searchParams.get("source") || "";
      const metricKey = url.searchParams.get("metricKey") || "";
      const result = await env.DB.prepare(
        `SELECT source,year,adm_cd,adm_nm,metric_key,metric_value,unit,fetched_at
         FROM regional_context_observations
         WHERE (? = 0 OR year = ?) AND (? = '' OR source = ?) AND (? = '' OR metric_key = ?)
         ORDER BY year DESC,adm_cd,metric_key LIMIT ?`
      ).bind(year,year,source,source,metricKey,metricKey,limit).all();
      return Response.json({data:result.results,count:result.results.length},{headers:{"Cache-Control":"no-store"}});
    }
    if (kind === "observations") {
      const financeCd = url.searchParams.get("financeCd") || "";
      const listNo = url.searchParams.get("listNo") || "";
      const accountCd = url.searchParams.get("accountCd") || "";
      const result = await env.DB.prepare(
        `SELECT o.*, i.finance_nm, i.region_name
         FROM financial_observations o JOIN institutions i USING(finance_cd)
         WHERE (? = '' OR o.finance_cd = ?) AND (? = '' OR o.list_no = ?)
           AND (? = '' OR o.account_cd = ?)
         ORDER BY o.base_month DESC LIMIT ?`
      ).bind(financeCd, financeCd, listNo, listNo, accountCd, accountCd, limit).all();
      return Response.json({ data: result.results, count: result.results.length });
    }
    return Response.json({ error: "kind must be institutions or observations" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
};