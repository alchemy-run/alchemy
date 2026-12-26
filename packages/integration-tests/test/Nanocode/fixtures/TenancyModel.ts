import { DurableObject } from "cloudflare:workers";
import model from "./ModelWorker.ts";

/** The revision whose instructions each held model request carried, in order. */
export class Requests extends DurableObject {
  async add(revision: string) {
    await this.ctx.storage.put("seen", [...(await this.seen()), revision]);
  }
  async seen(): Promise<string[]> {
    return (await this.ctx.storage.get<string[]>("seen")) ?? [];
  }
}

interface Env {
  REQUESTS: DurableObjectNamespace<Requests>;
}

/** The model stub, which never answers a prompt that says so: its turn is resumed by an alarm. */
export default {
  async fetch(request: Request, env: Env) {
    const requests = env.REQUESTS.get(env.REQUESTS.idFromName("all"));
    if (new URL(request.url).pathname === "/seen") return Response.json(await requests.seen());
    const body = await request.clone().text();
    if (!body.includes("never-answer")) return model.fetch(request);
    await requests.add(/revision-(one|two)/.exec(body)?.[1] ?? "none");
    await new Promise((resolve) => setTimeout(resolve, 300_000));
    return new Response(null, { status: 503 });
  },
};
