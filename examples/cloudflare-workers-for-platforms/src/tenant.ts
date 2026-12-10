/// <reference types="@cloudflare/workers-types" />

import { DurableObject } from "cloudflare:workers";

interface TenantEnv {
  COUNTER: DurableObjectNamespace<Counter>;
}

/** The tenant's own SQLite Durable Object. */
export class Counter extends DurableObject<TenantEnv> {
  increment(): number {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS hits (at INTEGER)");
    sql.exec("INSERT INTO hits VALUES (?)", Date.now());
    return sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM hits").one().n;
  }
}

/**
 * A tenant's Worker: the template's code, which every tenant runs.
 *
 * - `GET /`: counts the request in the tenant's own Durable Object.
 * - `GET /egress`: a `fetch()` to the internet, which the outbound Worker sees first.
 */
export default {
  async fetch(request: Request, env: TenantEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/egress") {
      const res = await fetch("https://example.com/");
      return new Response(await res.text(), { status: res.status, headers: res.headers });
    }
    return Response.json({ count: await env.COUNTER.getByName("visits").increment() });
  },
};
