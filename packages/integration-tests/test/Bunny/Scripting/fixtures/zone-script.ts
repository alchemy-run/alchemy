// An async Edge Script whose environment holds another resource's output.
import type { ZoneEnv } from "../EdgeScript.test.ts";

export default {
  async fetch(_request: Request, env: ZoneEnv): Promise<Response> {
    return Response.json(
      { greeting: env.GREETING, storageZone: env.STORAGE_ZONE },
      { headers: { "cache-control": "no-store" } },
    );
  },
};
