/// <reference types="@cloudflare/workers-types" />

/** Receives the data points another Worker writes to Analytics Engine. */
export default {
  async fetch(request: Request, env: { LOG: KVNamespace }): Promise<Response> {
    const body = await request.arrayBuffer();
    await env.LOG.put("ae-last", `${request.method} ${body.byteLength > 0 ? "body" : "empty"}`);
    return new Response("ok");
  },
};
