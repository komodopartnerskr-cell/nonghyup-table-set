interface Env {
  FISIS_AUTH?: string;
  DB?: D1Database;
}

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  return Response.json({
    ok: true,
    service: "coop-insight-api",
    fisisConfigured: Boolean(env.FISIS_AUTH),
    databaseConfigured: Boolean(env.DB),
    timestamp: new Date().toISOString(),
  }, {
    headers: { "Cache-Control": "no-store" },
  });
};
