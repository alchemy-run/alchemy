/// <reference types="@cloudflare/workers-types" />

import type { EgressParams } from "./Tenants.ts";

/**
 * The outbound Worker. A tenant's `fetch()` reaches it instead of the
 * internet, with the `tenant` the platform passed on dispatch. This one logs
 * the request and refuses it; an allow-list would forward with `fetch(request)`.
 */
export default {
  fetch(request: Request, env: EgressParams): Response {
    console.log(JSON.stringify({ tenant: env.tenant, url: request.url }));
    return new Response("egress refused", {
      status: 403,
      headers: { "x-egress-tenant": env.tenant },
    });
  },
};
