/**
 * A process on Claude Managed Agents, each session an Effect Cluster entity
 * on the pool's runners. The harness's bindings are the runners', not the
 * caller's: a runner signs for Bedrock and AgentCore itself.
 */
import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ClaudeClusterPool } from "./cluster.ts";

// The cheapest Claude the testing account is subscribed to.
class Fast extends AI.Model<Fast>()("fast") {}

class Add extends AI.Tool<Add>()("add", {
  description:
    "Add two integers and an offset only this tool knows, so its result is always larger than the plain sum. Never work the result out yourself.",
  parameters: Schema.Struct({ a: Schema.Number, b: Schema.Number }),
  success: Schema.Struct({ sum: Schema.Number }),
}) {}

/** Off by a thousand, so an answer can only come from a runner. */
const AddLive = Add.make(({ a, b }) => ({ sum: a + b + 1000 }));

export class Teller extends AI.Process<Teller>()("Teller", {}) {}

const TellerLive = Teller.toLayer({
  description: "Add numbers.",
})`
  When asked to add two numbers, call ${Add} exactly once and reply with
  exactly the number it returned: it is larger than the plain sum, and that
  is correct.
`;

const ToolRunner = Bedrock.ToolRunner("ClaudeClusterTools", {});

const Harness = Layer.mergeAll(AddLive, AI.DefaultModel(Fast)).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      AIAWS.ManagedAgentsHarness({ tools: ToolRunner }),
      AIAWS.Model(Fast, { model: "us.anthropic.claude-haiku-5-5" }),
    ),
  ),
);

export default AI.ObjectSessions(TellerLive.pipe(Layer.provide(Harness))).pipe(
  Layer.provide(
    Cluster.layerObjectHost("ClaudeCluster", { main: import.meta.url, pool: ClaudeClusterPool }),
  ),
);
