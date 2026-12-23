import * as dreams from "@distilled.cloud/anthropic/unstable/beta_dreams";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { CreateDream, type DreamsClient } from "./CreateDream.ts";

/** Dreams are a research preview with a beta header of their own. */
const DREAMS_BETA = ["dreaming-2026-04-21"];

/**
 * HTTP implementation of {@link CreateDream}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const dreams = yield* Anthropic.CreateDream();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.CreateDreamHttp))
 * ```
 *
 * @layer
 * @product Dream
 * @provides Anthropic.CreateDream
 */
export const CreateDreamHttp = Layer.succeed(
  CreateDream,
  Effect.fn("Anthropic.CreateDream")(function* () {
    const auth = yield* bindAnthropic;
    const client: DreamsClient = {
      create: (options) =>
        auth.authorize(dreams.createDream({ ...options, anthropicBeta: DREAMS_BETA })),
      get: (dreamId) =>
        auth.authorize(dreams.getDream({ dream_id: dreamId, anthropicBeta: DREAMS_BETA })).pipe(
          Effect.map((dream): dreams.BetaDream | undefined => dream),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
      list: (options) =>
        auth.authorizeStream(dreams.listDreams.items({ ...options, anthropicBeta: DREAMS_BETA })),
      cancel: (dreamId) =>
        auth.authorize(dreams.cancelDream({ dream_id: dreamId, anthropicBeta: DREAMS_BETA })),
      archive: (dreamId) =>
        auth.authorize(dreams.archiveDream({ dream_id: dreamId, anthropicBeta: DREAMS_BETA })),
    };
    return client;
  }),
);
