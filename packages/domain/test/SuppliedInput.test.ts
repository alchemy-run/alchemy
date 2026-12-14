import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import { expectTypeOf } from "vitest";
import * as Domain from "../src/index.ts";

const scope = { tenant: Schema.NonEmptyString };
class Tenant extends Domain.RequestContext<Tenant>()("Test/Tenant", Schema.String) {}
class Session extends RpcMiddleware.Service<Session, { provides: Tenant }>()("Test/Session") {
  static readonly supplies = Domain.Middleware.supply(
    scope,
    Effect.map(Tenant, (tenant) => ({ tenant })),
  );
}
class Inspect extends RpcMiddleware.Service<Inspect, { requires: Tenant }>()("Test/Inspect") {}
const middleware = [Session, Inspect] as const;
class Added extends Domain.Event("Added", { amount: Schema.Number }) {}
class Add extends Domain.Command("Add", {
  input: { ...scope, amount: Schema.Number },
  middleware,
  events: [Added],
  reply: { total: Schema.Number },
}) {}
class Counter extends Domain.Aggregate("Counter", {
  id: Schema.String,
  state: Schema.Number,
  initial: 0,
  commands: [Add],
  keyOf: (cmd) => cmd.tenant,
  decide: { Add: (_, cmd) => [new Added({ amount: cmd.amount })] },
  evolve: { Added: (n, event) => n + event.amount },
  reply: { Add: (total) => ({ total }) },
}) {}
class Read extends Domain.Query("Read", { input: scope, middleware, success: Schema.String }) {}
class Counters extends Domain.Model("Counters", { aggregates: [Counter], queries: [Read] }) {}
class Api extends Domain.Api("CounterApi", { model: Counters }) {}
const services = Layer.mergeAll(
  Counters.layer(Read.toLayer(Effect.succeed(({ tenant }) => Effect.succeed(tenant)))).pipe(
    Layer.provide(Domain.InMemory),
  ),
  Layer.succeed(Session, (effect, { headers }) =>
    Effect.provideService(effect, Tenant, headers["tenant"] ?? ""),
  ),
  Layer.succeed(Inspect, (effect, { payload }) =>
    Effect.gen(function* () {
      const tenant = yield* Tenant;
      expect(payload).toMatchObject({ input: { tenant } });
      return yield* effect;
    }),
  ),
);

it.effect("supplies the routing key per call before later middleware and query handlers", () =>
  Effect.gen(function* () {
    const client = yield* Api.clientInProcess;
    expectTypeOf<keyof Parameters<typeof client.Add>[0]>().toEqualTypeOf<"amount">();
    expectTypeOf<keyof Parameters<typeof client.Read>[0]>().toEqualTypeOf<never>();
    const add = (tenant: string) => client.Add({ amount: 2 }, { headers: { tenant } });
    const first = yield* Effect.all([add("a"), add("b")], { concurrency: 2 });
    expect(first.map((r) => r.reply.total)).toEqual([2, 2]);
    const next = yield* add("a");
    expect(next.reply.total).toBe(4);
    const read = yield* client.Read({}, { headers: { tenant: "b" } });
    expect(read).toBe("b");
  }).pipe(Effect.provide(services)),
);

it("rejects overrides on both the envelope and input, even with no caller fields", () => {
  for (const [schema, input] of [
    [Add.rpc.payloadSchema, { amount: 1 }],
    [Read.rpc.payloadSchema, {}],
  ] as const) {
    const accepts = Schema.is(Schema.toCodecJson(schema));
    expect(accepts({ input })).toBe(true);
    expect(accepts({ input, tenant: "other" })).toBe(false);
    expect(accepts({ input: { ...input, tenant: "other" } })).toBe(false);
  }
});

it.effect("rejects a missing or invalid supplied value before dispatch", () =>
  Effect.gen(function* () {
    const client = yield* Api.clientInProcess;
    const result = yield* Effect.exit(client.Add({ amount: 10 }));
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(services)),
);
