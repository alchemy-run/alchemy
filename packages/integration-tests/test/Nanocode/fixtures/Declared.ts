import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import * as RequestContext from "alchemy/RequestContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

export class Owner extends RequestContext.make<Owner>()("Declared/Owner", Schema.String) {}
class Identity extends RpcMiddleware.Service<Identity, { provides: Owner }>()(
  "Declared/Identity",
) {}
class Permit extends RpcMiddleware.Service<Permit>()("Declared/Permit") {}
class Claude extends AI.Model<Claude>()("claude-haiku-5-5", { middleware: [Identity, Permit] }) {}
export class Restricted extends AI.Model<Restricted>()("claude-sonnet-4-6", {
  middleware: [Identity, Permit],
}) {}
class Who extends AI.Tool<Who>()("whoami", {
  description: "Report the owner",
  parameters: Schema.Struct({}),
  success: Schema.String,
  middleware: [Identity],
}) {}
export class Interview extends AI.Process<Interview>()("Interview", { as: [Owner] }) {}
const InterviewLive = Interview.toLayer({
  description: "Interview",
})`declared-instructions: use ${AI.ToolGroup(Who)} with ${Claude} or ${Restricted}.`;

export default AgentSessions(
  "Declared",
  InterviewLive,
  {
    main: import.meta.url,
    model: Claude,
    provider: "claude",
    deleteSessions: true,
    token: Redacted.make(globalThis.__ALCHEMY_RUNTIME__ ? "" : crypto.randomUUID()),
    egress: { type: "service", worker: Worker.ref("Model") },
  },
  Layer.merge(
    Who.make(
      Effect.fn(function* () {
        return "owner-" + (yield* Owner);
      }),
    ),
    Layer.succeed(Permit, (effect, { rpc }) =>
      Effect.flatMap(Effect.serviceOption(Owner), (owner) =>
        owner._tag === "Some" && owner.value === "alice" && rpc._tag === "AI.Model/claude-haiku-5-5"
          ? effect
          : Effect.die("Not permitted"),
      ),
    ),
  ),
);
