import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";

export class Visits extends Cloudflare.DurableObject<
  Visits,
  { hit: () => Effect.Effect<number, never, RuntimeContext> }
>()("PluginAppVisits") {}

export const VisitsLive = Visits.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.gen(function* () {
      return {
        hit: Effect.fn(function* () {
          const next = ((yield* state.storage.get<number>("visits")) ?? 0) + 1;
          yield* state.storage.put("visits", next);
          return next;
        }),
      };
    });
  }),
);
