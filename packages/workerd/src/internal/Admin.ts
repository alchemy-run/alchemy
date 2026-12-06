/**
 * The Worker every pool runs beside its own Workers, for what a deploy has
 * to do inside the cluster. workerd has no API to run SQL on a D1 database
 * from outside, so this is how a deploy applies a database's migrations: a
 * `POST` with the pool's admin token runs a statement, or a batch as one
 * transaction, on a database that declared `migrations`.
 *
 * It binds only the databases that declared migrations, and answers nothing
 * without the token, which only the pool's nodes and the deploy hold, but
 * `GET /health`: a load balancer's health check that the node serves.
 *
 * @internal
 */

/** The admin Worker's name on a pool. A Worker of the pool can't take it. */
export const ADMIN_WORKER = "alchemy-admin";

/** The binding the admin Worker reads its token from. */
export const ADMIN_TOKEN_BINDING = "TOKEN";

/** The binding that maps a database's name to the binding that reaches it. */
export const ADMIN_DATABASES_BINDING = "DATABASES";

/** One request to the admin Worker. */
export type AdminRequest =
  | { readonly database: string; readonly sql: string; readonly params?: ReadonlyArray<unknown> }
  | { readonly database: string; readonly batch: ReadonlyArray<string> };

/** Its answer: a SQL error is `ok: false` in a 200, as the database reported it. */
export type AdminResponse =
  | { readonly ok: true; readonly rows: Array<Record<string, unknown>> }
  | { readonly ok: false; readonly error: string };

/** The admin Worker's module, written into the node image as it is. */
export const ADMIN_MODULE = `const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const same = (a, b) => {
  const encoder = new TextEncoder();
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
};

export default {
  async fetch(request, env) {
    // What a load balancer's health check asks: the node serves requests.
    if (request.method === "GET" && new URL(request.url).pathname === "/health") {
      return new Response("ok");
    }
    const given = request.headers.get("authorization") ?? "";
    if (request.method !== "POST" || !same(given, "Bearer " + env.${ADMIN_TOKEN_BINDING})) {
      return json({ ok: false, error: "forbidden" }, 403);
    }
    const body = await request.json();
    const binding = env.${ADMIN_DATABASES_BINDING}[body.database];
    if (binding === undefined) {
      return json({ ok: false, error: "unknown database '" + body.database + "'" }, 404);
    }
    const database = env[binding];
    try {
      if (Array.isArray(body.batch)) {
        if (body.batch.length > 0) {
          await database.batch(body.batch.map((statement) => database.prepare(statement)));
        }
        return json({ ok: true, rows: [] });
      }
      const result = await database
        .prepare(body.sql)
        .bind(...(body.params ?? []))
        .all();
      return json({ ok: true, rows: result.results ?? [] });
    } catch (error) {
      return json({ ok: false, error: String(error?.message ?? error) });
    }
  },
};
`;
