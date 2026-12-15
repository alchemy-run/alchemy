// Async Worker that calls a `Worker.ref` pinned to another stage through a
// named-entrypoint binding (`API`).
interface Env {
  API: { greet(name: string): Promise<string> };
}

export default {
  fetch: async (_request: Request, env: Env) => {
    try {
      return new Response(await env.API.greet("alice"));
    } catch (err) {
      return new Response(`caller failed: ${String(err)}`, { status: 500 });
    }
  },
};
