export default {
  async fetch(
    request: Request,
    env: { TOKEN: string; FILES: { put(key: string, value: string): Promise<unknown> } },
  ) {
    const path = new URL(request.url).pathname;
    if (path === "/turn") {
      const { account, request_id, status, metric } = (await request.json()) as {
        account: string;
        request_id: string;
        status: string;
        metric: { type: string; status: string; usage?: { outputTokens: number } };
      };
      if (
        metric.type !== "turn" ||
        metric.status !== status ||
        (status === "completed" && !metric.usage?.outputTokens)
      )
        return new Response(null, { status: 400 });
      await env.FILES.put(status + "/" + account + "/" + request_id, "done");
      return new Response(null, { status: 204 });
    }
    if (path === "/mcp") {
      const authority = JSON.parse(
        decodeURIComponent(request.headers.get("x-nanocode-authority")!),
      );
      const account: string = authority.account_id;
      if (account !== "test" && !account.startsWith("tenant-"))
        return new Response(null, { status: 403 });
      const { id, method, params } = (await request.json()) as {
        id: number;
        method: string;
        params: { protocolVersion: string };
      };
      if (method === "initialize")
        await env.FILES.put("mcp/" + account + "/" + crypto.randomUUID(), "initialize");
      const result =
        method === "initialize"
          ? {
              protocolVersion: params.protocolVersion,
              serverInfo: { name: "catalog", version: "1" },
              capabilities: { tools: {} },
            }
          : method === "tools/list"
            ? {
                tools: [
                  {
                    name: "lookup",
                    description: "Lookup",
                    inputSchema: { type: "object", properties: {} },
                  },
                ],
              }
            : { content: [{ type: "text", text: "found-record" }] };
      return Response.json({ jsonrpc: "2.0", id, result });
    }
    const { token, grant } = (await request.json()) as { token?: string; grant?: string };
    if (new URL(request.url).pathname === "/active")
      return new Response(null, { status: grant === "revoked" ? 403 : 204 });
    const [key, role] = token?.split(".") ?? [];
    if (key !== env.TOKEN) return new Response(null, { status: 401 });
    return Response.json({
      account: role?.startsWith("tenant-") ? role : role === "other" ? "another" : "test",
      read_only: role === "reader",
      grant: role ?? "writer",
      expires_at: role === "expired" ? 1 : Date.now() + (role === "short" ? 2500 : 60_000),
    });
  },
};
