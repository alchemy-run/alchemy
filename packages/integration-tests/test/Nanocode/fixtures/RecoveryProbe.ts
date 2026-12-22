/** Exercise the private SDK receipt protocol with the original call ID from the turn. */
export default {
  async fetch(
    request: Request,
    env: { TOKEN: string; TOOLS: { fetch(request: Request): Promise<Response> } },
  ) {
    if (request.method !== "POST" || request.headers.get("authorization") !== "Bearer " + env.TOKEN)
      return new Response(null, { status: 401 });
    const { id, session } = (await request.json()) as { id: string; session: string };
    const recover = (call_id: string, grant = "writer", session_id = session) =>
      env.TOOLS.fetch(
        new Request("https://agent.internal/recover", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "confirm",
            authority: { account_id: "test", session_id, session_name: "one/two" },
            grant,
            context: { call_id, session_id },
            stateBinding: "NANOCODE_STATE_Assistant",
          }),
        }),
      );
    const found = await recover(id);
    return Response.json({
      receipt: await found.json(),
      missing: (await recover("missing")).status,
      pending: (await recover("pending")).status,
      rejected: (await recover(id, "reader")).status,
      // A call left over from a session that was deleted before this one took its name.
      stale: (await recover(id, "writer", crypto.randomUUID())).status,
    });
  },
};
