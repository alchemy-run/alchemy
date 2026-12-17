/// <reference types="@cloudflare/workers-types" />

/** A Tail Worker: it records that another Worker's invocation reached it. */
export default {
  async tail(events: TraceItem[], env: { LOG: KVNamespace }): Promise<void> {
    const outcomes = events.map((event) => event.outcome).join(",");
    await env.LOG.put("tail-last", outcomes);
  },
};
