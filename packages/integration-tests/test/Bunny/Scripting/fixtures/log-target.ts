// The script the bindings fixture reads statistics and logs of: an async
// Edge Script that logs one line per request.
export default {
  async fetch(request: Request): Promise<Response> {
    const marker = new URL(request.url).searchParams.get("marker") ?? "none";
    console.log(`bindings-target ${marker}`);
    return Response.json({ marker }, { headers: { "cache-control": "no-store" } });
  },
};
