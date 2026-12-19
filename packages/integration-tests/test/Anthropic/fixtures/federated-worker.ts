import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/** A well-formed rule id and organization id that belong to nobody. */
export const NOBODYS_RULE = "fdrl_011CZkZDLs7fYzm1hXNPeRjv";
export const NOBODYS_ORGANIZATION = "00000000-0000-4000-8000-000000000000";

/**
 * A Worker whose one Anthropic binding signs in by workload identity
 * federation, against a rule that does not exist. It holds no Anthropic key:
 * its one route reports how the call ended.
 */
export default class FederatedWorker extends Cloudflare.Worker<FederatedWorker>()(
  "FederatedWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const models = yield* Anthropic.ReadModels();
    return {
      fetch: Effect.gen(function* () {
        const exit = yield* Effect.exit(models.get("claude-haiku-4-5"));
        if (exit._tag === "Success") return yield* HttpServerResponse.json({ outcome: "answered" });
        // The SDK reports a credential that could not be resolved as its own
        // `SdkError`, with what refused it as the cause.
        const failure = Cause.squash(exit.cause);
        const defect =
          typeof failure === "object" && failure !== null && "cause" in failure
            ? failure.cause
            : failure;
        const tagged =
          typeof defect === "object" && defect !== null && "_tag" in defect ? defect : undefined;
        return yield* HttpServerResponse.json({
          outcome: tagged === undefined ? "failed" : String(tagged._tag),
          message: tagged !== undefined && "message" in tagged ? String(tagged.message) : "",
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Anthropic.ReadModelsHttp,
        Anthropic.federated({ rule: NOBODYS_RULE, organizationId: NOBODYS_ORGANIZATION }),
      ),
    ),
  ),
) {}
