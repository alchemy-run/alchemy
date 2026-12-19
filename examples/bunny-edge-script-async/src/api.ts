// An async Edge Script: an ordinary handler file, bundled as written. The
// handler gets the request and the script's environment.
import type { ApiEnv } from "../alchemy.run.ts";

// The script is served through a pull zone: nothing it answers is cached.
const headers = { "cache-control": "no-store" };

export default {
  async fetch(request: Request, env: ApiEnv): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/files/") || pathname.endsWith("/")) {
      return new Response(`${env.GREETING}: PUT or GET /files/<name>`, { headers });
    }

    // Edge Storage's HTTP API, with the zone's password.
    const file = `https://${env.STORAGE_HOSTNAME}/${env.STORAGE_ZONE}/${pathname.slice("/files/".length)}`;
    const auth = { AccessKey: env.STORAGE_PASSWORD };

    if (request.method === "PUT") {
      const stored = await fetch(file, {
        method: "PUT",
        headers: auth,
        body: await request.text(),
      });
      return new Response(stored.ok ? "stored" : "upload failed", {
        status: stored.ok ? 201 : 502,
        headers,
      });
    }

    const found = await fetch(file, { headers: auth });
    if (found.status === 404) return new Response("not found", { status: 404, headers });
    return new Response(found.body, { status: found.ok ? 200 : 502, headers });
  },
};
