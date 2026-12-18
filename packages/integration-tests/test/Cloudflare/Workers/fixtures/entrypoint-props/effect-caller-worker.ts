/// <reference types="@cloudflare/workers-types" />

/** The RPC surface of the Effect `Api` entrypoint in `effect-worker.ts`. */
interface EffectApi {
  greet(name: string): Promise<string>;
  getProps(): Promise<Record<string, unknown>>;
  viaDo(): Promise<string>;
  fetch(request: Request | string): Promise<Response>;
}

/**
 * Plain Worker whose `API` binding targets the Effect Worker's named `Api`
 * entrypoint (`Cloudflare.WorkerEntrypoint(effectWorker, { entrypoint: "Api", props })`).
 *
 * GET /greet?name=foo  →  `Api.greet(name)` over JS RPC
 * GET /props           →  JSON of `Api`'s `ctx.props` over JS RPC
 * GET /via-do          →  `Api.viaDo()`, which calls a Durable Object
 * GET /fetch           →  `Api.fetch()`, the entrypoint's fetch handler
 */
export default {
  async fetch(request: Request, env: { API: EffectApi }): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/greet") {
        return new Response(await env.API.greet(url.searchParams.get("name") ?? "world"));
      }
      if (url.pathname === "/props") {
        return Response.json(await env.API.getProps());
      }
      if (url.pathname === "/via-do") {
        return new Response(await env.API.viaDo());
      }
      if (url.pathname === "/fetch") {
        const inner = await env.API.fetch("https://api.internal/");
        return new Response(`via-fetch:${await inner.text()}`, { status: inner.status });
      }
      return new Response("caller up");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return new Response(`caller failed: ${message}`, { status: 500 });
    }
  },
};
