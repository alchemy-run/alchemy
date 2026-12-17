import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Nanocode from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

class Fast extends AI.Model<Fast>()("fast") {}
const FastLive = AICloudflare.Model(Fast, {
  model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  parameters: { temperature: 0, maxTokens: 256 },
});

class Lookup extends AI.Tool<Lookup>()("lookup", {
  description: "Find the tracking code for an order.",
  parameters: Schema.Struct({ order: Schema.String }),
  success: Schema.String,
  replay: "safe",
}) {}
const LookupLive = Lookup.make(({ order }) => (order === "42" ? "DELTA-6732" : "unknown"));

class Clerk extends (AI.Process<Clerk>()("Clerk", { description: "Look up shipments." })`
 Call ${Lookup} with the order number and reply with only the tracking code.
`) {}

class Desk extends Cloudflare.DurableObject<Desk>()(
  "Desk",
  Effect.gen(function* () {
    const clerk = yield* Clerk;
    return Effect.succeed({
      track: Effect.fn(function* () {
        const reply = yield* clerk
          .get("shipping")
          .prompt("Track order 42.", { requestId: "order-42" });
        return reply.text;
      }, Effect.orDie),
    });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Nanocode.HarnessLive, AI.DefaultModel(Fast), LookupLive).pipe(
        Layer.provide(Layer.mergeAll(DurableObjectStorage(), FastLive)),
      ),
    ),
  ),
) {}

export default class Api extends Cloudflare.Worker<Api>()(
  "TrackingApi",
  { main: import.meta.url },
  Effect.gen(function* () {
    const desk = yield* Desk;
    return {
      fetch: Effect.gen(function* () {
        return HttpServerResponse.text(yield* desk.getByName("demo").track());
      }),
    };
  }),
) {}
