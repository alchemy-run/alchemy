import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import * as RequestContext from "alchemy/RequestContext";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

export const token = Redacted.make(globalThis.__ALCHEMY_RUNTIME__ ? "" : crypto.randomUUID());

export class Owner extends RequestContext.make<Owner>()("Tenancy/Owner", Schema.String) {}
export class Tenant extends RequestContext.make<Tenant>()("Tenancy/Tenant", Schema.String) {}
class Guard extends RpcMiddleware.Service<Guard>()("Tenancy/Guard") {}
class Claude extends AI.Model<Claude>()("claude-haiku-5-5", { middleware: [Guard] }) {}

/** One Agent whose two entry modules differ in what the process's sessions act as. */
export const tenancy = <Service, As>(
  main: string,
  layer: Parameters<
    typeof AgentSessions<Service, "Tenancy", As, readonly [], typeof Claude, "claude">
  >[1],
) =>
  AgentSessions(
    "Tenancy",
    layer,
    {
      main,
      model: Claude,
      provider: "claude",
      token,
      deleteSessions: true,
      workersDev: true,
      egress: { type: "service", worker: Worker.ref("Model") },
    },
    Layer.succeed(Guard, (effect) => effect),
  );
