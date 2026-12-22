import { authenticate } from "../../../../nanocode/src/internal/runnerServices.ts";

const authority = {
  async fetch(request: Request) {
    if (new URL(request.url).pathname === "/active") return new Response(null, { status: 204 });
    const { token } = (await request.json()) as { token: string };
    if (token !== "owner" && token !== "reader") return new Response(null, { status: 401 });
    return Response.json({ account: "test", read_only: token === "reader" });
  },
};

/**
 * The slice of a Nanocode runner's HTTP API the session bindings call, held
 * in memory, behind the deployed runner's own authentication. `owner` may do
 * anything; `reader` is a read-only principal. Session `moved` answers every POST as a moved lease.
 * Session `busy` answers its first request as an isolate at capacity, asking
 * for a retry after one second; session `overloaded` asks for a minute on
 * every request. A hand token minted for a session may only attach a hand,
 * and the runner records each attach request.
 */
export function memoryRunner() {
  const turns = new Map<string, { request_id: string; status: string; ok: { message: string } }>();
  const events: { seq: number; request_id: string; created_at: number; event: unknown }[] = [];
  const requests: string[] = [];
  const sentAt: number[] = [];
  const attached: { path: string; headers: Record<string, string> }[] = [];
  const fetch = async (request: Request) => {
    const url = new URL(request.url);
    requests.push(`${request.method} ${url.pathname}`);
    sentAt.push(performance.now());
    const token = request.headers.get("authorization");
    const [, , session, resource, id] = url.pathname.split("/").map(decodeURIComponent);
    if (resource === "hands" && request.method === "GET" && token === `Bearer hand-${session}`) {
      attached.push({ path: url.pathname, headers: Object.fromEntries(request.headers) });
      return new Response("attached", { status: 200 });
    }
    if (!(await authenticate(request, { AUTH: authority })))
      return Response.json({ error: "unauthorized" }, { status: 401 });
    if (
      session === "overloaded" ||
      (session === "busy" && requests.filter((line) => line.includes("/busy/")).length === 1)
    )
      return Response.json(
        { error: "isolate memory budget exhausted", retryable: true },
        { status: 503, headers: { "retry-after": session === "busy" ? "1" : "60" } },
      );
    if (session === "moved" && request.method === "POST")
      return Response.json(
        { code: "lease_moved", error: "runner lease moved; retry request" },
        { status: 409 },
      );
    if (resource === "hands" && request.method === "POST")
      return Response.json({ token: `hand-${session}` });
    if (resource === "turns" && request.method === "POST") {
      const body = (await request.json()) as { request_id: string; prompt: string };
      const key = `${session}/${body.request_id}`;
      if (!turns.has(key)) {
        turns.set(key, {
          request_id: body.request_id,
          status: "completed",
          ok: { message: `echo: ${body.prompt}` },
        });
        for (const type of ["input.accepted", "run.completed"])
          events.push({
            seq: events.length + 1,
            request_id: body.request_id,
            created_at: 0,
            event: { source: "agent", event: { type, payload: {} } },
          });
      }
      return Response.json(turns.get(key));
    }
    if (resource === "turns" && id) {
      const turn = turns.get(`${session}/${id}`);
      return turn ? Response.json(turn) : Response.json({ error: "not found" }, { status: 404 });
    }
    if (resource === "events" && request.headers.get("accept")?.includes("text/event-stream"))
      return new Response(
        `id: 1\ndata: ${JSON.stringify({ seq: 1, request_id: "first", created_at: 0, event: {} })}\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    if (resource === "events") {
      const after = Number(url.searchParams.get("after") ?? 0);
      return Response.json({
        events: events.filter((event) => event.seq > after),
        has_more: false,
        next_cursor: events.length,
      });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  };
  return { fetch, requests, sentAt, attached };
}
