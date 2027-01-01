import * as Domain from "@alchemy.run/domain";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

export class Added extends Domain.Event("Added", {}) {}
export class Add extends Domain.Command("Add", { input: { id: Schema.String }, events: [Added] }) {}
export class Counter extends Domain.Aggregate("Counter", {
  id: Schema.String,
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  commands: [Add],
  keyOf: (command) => command.id,
  decide: { Add: () => [new Added()] },
  evolve: { Added: ({ total }) => ({ total: total + 1 }) },
}) {}

export class Expired extends Domain.Rejection("Expired") {}

/** The `x-expires` header is the epoch time in milliseconds at which the caller's session ends. */
export class Session extends RpcMiddleware.Service<Session>()("LiveReads/Session", {
  error: Expired,
}) {}
export const SessionLive = Layer.succeed(
  Session,
  Effect.fn(function* (effect, { headers }) {
    const expires = Number(headers["x-expires"]);
    if (!(expires > (yield* Clock.currentTimeMillis))) return yield* new Expired();
    return yield* effect.pipe(Effect.tap(Domain.setExpiry(expires)));
  }),
);

export class Total extends Domain.View("Total", {
  from: [Counter],
  key: Counter,
  middleware: [Session],
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  evolve: { Added: ({ total }) => ({ total: total + 1 }) },
}) {}

export class Counting extends Domain.Model("Counting", { aggregates: [Counter], views: [Total] }) {}
export class CountingApi extends Domain.Api("CountingApi", {
  model: Counting,
  commands: ["Add"],
  views: ["Total"],
}) {}
