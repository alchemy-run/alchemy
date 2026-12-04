/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from "cloudflare:workers";
import type { PlainEnv } from "./plain-bindings.ts";

/** A class the module exports itself, with no Alchemy code in it. */
export class Tally extends DurableObject {
  async add(): Promise<number> {
    const n = ((await this.ctx.storage.get<number>("n")) ?? 0) + 1;
    await this.ctx.storage.put("n", n);
    return n;
  }
}

/** A Worker written without Effect: its handlers read `env` directly. */
export default {
  async fetch(_request: Request, env: PlainEnv): Promise<Response> {
    await env.NOTES.put("plain", env.GREETING);
    const tally = await env.TALLY.get(env.TALLY.idFromName("plain")).add();
    return Response.json({ note: await env.NOTES.get("plain"), tally });
  },
};
