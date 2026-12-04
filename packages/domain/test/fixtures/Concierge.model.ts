import * as Domain from "@alchemy.run/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Order, OrderPlaced } from "./Shop.model.ts";

/** Who a session acts as. */
export class Actor extends Domain.RequestContext<Actor>()("Concierge/Actor", Schema.String) {}

/**
 * An AI process, as the explorer recognises one without `@alchemy.run/ai`:
 * a service with the key a process hosted by name carries.
 */
export class Helper extends Context.Service<
  Helper,
  {
    readonly start: (key: string, options: { readonly as: unknown }) => Effect.Effect<void>;
    readonly get: (key: string) => { readonly send: (text: string) => Effect.Effect<void> };
  }
>()("Concierge/Helper") {
  static readonly "~alchemy/AI/Hosted" = {};
}

/** Whenever an order is placed, start a session for it as the concierge's bot. */
export class Welcome extends Domain.Policy("Welcome", {
  from: Order,
  on: [OrderPlaced],
}) {}

export const WelcomeLive = Welcome.toLayer(
  Effect.gen(function* () {
    const helper = yield* Helper;
    return Effect.fn(function* ({ source }) {
      yield* helper.start(source.id, { as: Actor.context("bot") });
      yield* helper.get(source.id).send("An order was placed.");
    });
  }),
);

/** A shop whose policy hands each order to a session that acts as someone. */
export class Concierge extends Domain.Model("Concierge", {
  aggregates: [Order],
  policies: [Welcome],
}) {}

export class ConciergeApi extends Domain.Api("ConciergeApi", {
  model: Concierge,
  commands: ["Place"],
  views: [],
  streams: [],
  queries: [],
}) {}
