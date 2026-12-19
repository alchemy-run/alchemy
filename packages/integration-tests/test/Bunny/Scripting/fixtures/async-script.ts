// An async Edge Script: an ordinary handler file, bundled as written. The
// handler gets the request and the script's environment.
import type { AsyncEnv } from "../EdgeScript.test.ts";

const VERSION = "v1";

const digest = async (text: string) => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

export default {
  async fetch(request: Request, env: AsyncEnv): Promise<Response> {
    if (new URL(request.url).pathname !== "/") {
      return new Response("not found", { status: 404 });
    }
    return Response.json(
      {
        version: VERSION,
        greeting: env.GREETING ?? null,
        count: env.COUNT ?? null,
        // Proves the secret arrived without printing it.
        apiKeyDigest: env.API_KEY ? await digest(env.API_KEY) : null,
      },
      { headers: { "cache-control": "no-store" } },
    );
  },
};
