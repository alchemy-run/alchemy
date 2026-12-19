import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { FEDERATION_TEST_AUDIENCE, organizationId, WorkerTrust } from "./federated-trust.ts";

const Identity = Layer.effect(
  Anthropic.FederatedIdentity,
  Effect.gen(function* () {
    const rule = yield* WorkerTrust;
    return {
      rule: rule.federationRuleId,
      organizationId,
      audience: FEDERATION_TEST_AUDIENCE,
    };
  }),
);

/**
 * A Worker that holds no Anthropic key and signs in through the suite's
 * standing federation rule. Its one route reads a model with the token the
 * exchange gave it.
 */
export default class FederatedLiveWorker extends Cloudflare.Worker<FederatedLiveWorker>()(
  "FederatedLiveWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const models = yield* Anthropic.ReadModels();
    return {
      fetch: Effect.gen(function* () {
        const exit = yield* Effect.exit(models.get("claude-haiku-4-5"));
        if (exit._tag === "Success") {
          return yield* HttpServerResponse.json({ outcome: "answered", model: exit.value?.id });
        }
        const failure = Cause.squash(exit.cause);
        const defect =
          typeof failure === "object" && failure !== null && "cause" in failure
            ? (failure.cause ?? failure)
            : failure;
        const tagged =
          typeof defect === "object" && defect !== null && "_tag" in defect ? defect : undefined;
        return yield* HttpServerResponse.json({
          outcome: tagged === undefined ? "failed" : String(tagged._tag),
          message: tagged !== undefined && "message" in tagged ? String(tagged.message) : "",
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Anthropic.ReadModelsHttp, Identity))),
) {}
