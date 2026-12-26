import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as AIE2B from "@alchemy.run/ai/E2B";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as E2B from "@alchemy.run/e2b";
import * as Nanocode from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

class Coder extends AI.Model<Coder>()("coder") {}
class Engineer extends AI.Process<Engineer>()("Engineer", {}) {}
const model = AICloudflare.Model(Coder, { model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" });
const tools = AIE2B.Sandboxes(E2B.Template("Node", { image: "node:22-bookworm" })).pipe(
  Layer.provide(AI.EphemeralWorkspaces),
);
const live = Engineer.toLayer({ description: "Build and test JavaScript." })`
Use ${AI.CodeMode(AI.CodingTools)} to edit files and run node --test. Report the test result.
`;
const sessions = AICloudflare.DurableObjectSessions(
  live.pipe(
    Layer.provide(
      Layer.mergeAll(Nanocode.HarnessLive, Nanocode.CodingTools, AI.DefaultModel(Coder)).pipe(
        Layer.provideMerge(Layer.mergeAll(model, tools, DurableObjectStorage())),
      ),
    ),
  ),
);
export default class Api extends Cloudflare.Worker<Api>()(
  "CodingApi",
  Effect.map(Config.Redacted("CODING_TOKEN"), (token) => ({
    main: import.meta.url,
    env: { CODING_TOKEN: token },
  })),
  Effect.gen(function* () {
    const engineer = yield* Engineer;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const token = Redacted.value(yield* Config.Redacted("CODING_TOKEN"));
        if (!token || request.headers.authorization !== "Bearer " + token)
          return Response.empty({ status: 401 });
        const key = /^\/projects\/([a-z0-9-]+)$/.exec(
          new URL(request.url, "https://coding").pathname,
        )?.[1];
        if (!key) return Response.empty({ status: 404 });
        if (request.method === "DELETE") {
          yield* engineer.delete(key);
          return Response.empty({ status: 204 });
        }
        if (request.method !== "POST") return Response.empty({ status: 405 });
        const reply = yield* engineer
          .get(key)
          .prompt(yield* request.text, { requestId: request.headers["idempotency-key"] });
        return yield* Response.json(reply);
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(sessions)),
) {}
