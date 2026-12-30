interface Env { DB: D1Database; IMPORT_TOKEN: string }
type Institution = { finance_cd:string; finance_nm:string; sector_cd?:string; sector_nm?:string; address?:string; region_name?:string; city_name?:string };
type Observation = { finance_cd:string; list_no:string; account_cd:string; term:"Y"|"Q"|"H"; base_month:string; value?:number|null; raw_value?:string; unit?:string; source_payload?:string };
type RegionalIndicator = { source:string; year:number; adm_cd:string; adm_nm:string; metric_key:string; metric_value?:number|null; unit?:string };
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.IMPORT_TOKEN || request.headers.get("Authorization") !== `Bearer ${env.IMPORT_TOKEN}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  let payload: { institutions?:Institution[]; observations?:Observation[]; regionalIndicators?:RegionalIndicator[] };
  try { payload = await request.json(); } catch { return Response.json({error:"Invalid JSON"}, {status:400}); }
  const statements: D1PreparedStatement[] = [];
  for (const x of payload.institutions || []) {
    if (!x.finance_cd || !x.finance_nm) continue;
    statements.push(env.DB.prepare(
      `INSERT INTO institutions(finance_cd,finance_nm,sector_cd,sector_nm,address,region_name,city_name)
       VALUES(?,?,?,?,?,?,?) ON CONFLICT(finance_cd) DO UPDATE SET
       finance_nm=excluded.finance_nm, sector_cd=excluded.sector_cd, sector_nm=excluded.sector_nm,
       address=excluded.address, region_name=excluded.region_name, city_name=excluded.city_name,
       updated_at=CURRENT_TIMESTAMP`
    ).bind(x.finance_cd,x.finance_nm,x.sector_cd||null,x.sector_nm||null,x.address||null,x.region_name||null,x.city_name||null));
  }
  for (const x of payload.observations || []) {
    if (!x.finance_cd || !x.list_no || !x.account_cd || !x.base_month || !["Y","Q","H"].includes(x.term)) continue;
    statements.push(env.DB.prepare(
      `INSERT INTO financial_observations(finance_cd,list_no,account_cd,term,base_month,value,raw_value,unit,source_payload)
       VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(finance_cd,list_no,account_cd,term,base_month) DO UPDATE SET
       value=excluded.value,raw_value=excluded.raw_value,unit=excluded.unit,
       source_payload=excluded.source_payload,fetched_at=CURRENT_TIMESTAMP`
    ).bind(x.finance_cd,x.list_no,x.account_cd,x.term,x.base_month,x.value??null,x.raw_value||null,x.unit||null,x.source_payload||null));
  }
  for (const x of payload.regionalIndicators || []) {
    if (!x.source || !x.year || !x.adm_cd || !x.metric_key) continue;
    statements.push(env.DB.prepare(
      `INSERT INTO regional_context_observations(source,year,adm_cd,adm_nm,metric_key,metric_value,unit)
       VALUES(?,?,?,?,?,?,?) ON CONFLICT(source,year,adm_cd,metric_key) DO UPDATE SET
       adm_nm=excluded.adm_nm,metric_value=excluded.metric_value,unit=excluded.unit,fetched_at=CURRENT_TIMESTAMP`
    ).bind(x.source,x.year,x.adm_cd,x.adm_nm,x.metric_key,x.metric_value??null,x.unit||null));
  }
  for (let i=0;i<statements.length;i+=80) await env.DB.batch(statements.slice(i,i+80));
  return Response.json({ok:true,institutions:(payload.institutions||[]).length,observations:(payload.observations||[]).length,regionalIndicators:(payload.regionalIndicators||[]).length});
};