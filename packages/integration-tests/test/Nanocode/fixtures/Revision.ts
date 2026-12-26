import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

export const token = Redacted.make(globalThis.__ALCHEMY_RUNTIME__ ? "" : crypto.randomUUID());

// A guarded model makes the runner and its tools Worker bind to each other.
class Guard extends RpcMiddleware.Service<Guard>()("Revision/Guard") {}
class Claude extends AI.Model<Claude>()("claude-haiku-5-5", { middleware: [Guard] }) {}
export class Revision extends AI.Process<Revision>()("Revision", {}) {}

/** One Agent whose two entry modules differ only in the process's instructions. */
export const revision = (main: string, layer: ReturnType<ReturnType<typeof Revision.toLayer>>) =>
  AgentSessions(
    "Revision",
    layer,
    {
      main,
      model: Claude,
      provider: "claude",
      token,
      workersDev: true,
      egress: { type: "service", worker: Worker.ref("Model") },
    },
    Layer.succeed(Guard, (effect) => effect),
  );
