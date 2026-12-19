/**
 * The slice of a Nanocode runner's HTTP API the session bindings call, held
 * in memory. `owner` may do anything; `reader` may only send GETs, like a
 * read-only principal. Session `moved` answers every POST as a moved lease.
 */
export function memoryRunner() {
  const turns = new Map<string, { request_id: string; status: string; ok: { message: string } }>();
  const events: { seq: number; request_id: string; created_at: number; event: unknown }[] = [];
  const requests: string[] = [];
  const fetch = async (request: Request) => {
    const url = new URL(request.url);
    requests.push(`${request.method} ${url.pathname}`);
    const token = request.headers.get("authorization");
    if (token !== "Bearer owner" && !(token === "Bearer reader" && request.method === "GET"))
      return Response.json({ error: "unauthorized" }, { status: 401 });
    const [, , session, resource, id] = url.pathname.split("/").map(decodeURIComponent);
    if (session === "moved" && request.method === "POST")
      return Response.json(
        { code: "lease_moved", error: "runner lease moved; retry request" },
        { status: 409 },
      );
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
  return { fetch, requests };
}
