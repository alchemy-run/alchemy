/**
 * Type-level regressions for `toHttpApi` (#3850): each published call is an
 * endpoint with its own request and response types, so `HttpApiClient` over
 * the published `api` answers with what the Api's own client answers.
 */
import * as Domain from "@alchemy.run/domain";
import { toHttpApi } from "@alchemy.run/domain/Http";
import * as Effect from "effect/Effect";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(_: T) => {};

class TooMany extends Domain.Rejection("TooMany", { max: Schema.Int }) {}
class Hidden extends Domain.Rejection("Hidden") {}

class Added extends Domain.Event("Added", { amount: Schema.Int }) {}
class Add extends Domain.Command("Add", {
  input: { id: Schema.String, amount: Schema.Int },
  events: [Added],
  rejects: [TooMany],
  reply: { total: Schema.Int },
}) {}
class Reset extends Domain.Command("Reset", { input: { id: Schema.String }, events: [] }) {}

class Counter extends Domain.Aggregate("Counter", {
  id: Schema.String,
  state: Schema.Int,
  initial: 0,
  commands: [Add, Reset],
  keyOf: (command) => command.id,
  decide: {
    Add: (_, cmd) => Effect.succeed([new Added({ amount: cmd.amount })]),
    Reset: () => Effect.succeed([]),
  },
  evolve: { Added: (s, e) => s + e.amount },
  reply: { Add: (s) => ({ total: s }) },
}) {}

class Total extends Domain.View("Total", {
  from: [Counter],
  key: Counter,
  rejects: [Hidden],
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  evolve: { Added: (s, e) => ({ total: s.total + e.amount }) },
}) {}

class Largest extends Domain.Query("Largest", {
  input: { min: Schema.Int },
  success: Schema.Struct({ id: Schema.String, total: Schema.Int }),
  paged: true,
  rejects: [Hidden],
}) {}

class Model extends Domain.Model("Counters", {
  aggregates: [Counter],
  views: [Total],
  queries: [Largest],
}) {}
class Api extends Domain.Api("CounterApi", { model: Model }) {}

/** The Api's own client, which the HTTP client must agree with. */
type Own = Effect.Success<typeof Api.clientInProcess>;

const http = toHttpApi(Api, {
  expose: ["Add", "Reset", "Largest", "Total.get", "Total.watch"],
});

Effect.gen(function* () {
  const client = yield* HttpApiClient.make(http.api);

  // A command takes its input in a JSON body, and answers with its receipt.
  const added = yield* client.CounterApi.Add({ payload: { input: { id: "a", amount: 1 } } });
  assertType<Equals<typeof added, Effect.Success<ReturnType<Own["Add"]>>>>(true);
  // Its rejections are the endpoint's typed failures.
  const failure = yield* Effect.flip(
    client.CounterApi.Add({ payload: { input: { id: "a", amount: 1 } } }),
  );
  type Rejected<E> = Extract<E, { readonly _tag: "TooMany" }>;
  assertType<Equals<Rejected<typeof failure>, Rejected<Effect.Error<ReturnType<Own["Add"]>>>>>(
    true,
  );
  yield* client.CounterApi.Reset({ payload: { input: { id: "a" }, consistency: "strong" } });

  // A query takes its input and paging in a JSON body, and answers with a page.
  const page = yield* client.CounterApi.Largest({ payload: { input: { min: 1 }, take: 10 } });
  assertType<Equals<typeof page, Effect.Success<ReturnType<Own["Largest"]>>>>(true);

  // A view's `get` takes the key as a path parameter.
  const total = yield* client.CounterApi["Total.get"]({ params: { key: "a" }, query: {} });
  assertType<Equals<typeof total, Effect.Success<ReturnType<Own["Total"]["get"]>>>>(true);

  // A live read answers with a Stream of the frames the Api's own `watch` streams.
  const frames = yield* client.CounterApi["Total.watch"]({ params: { key: "a" } });
  assertType<
    Equals<Stream.Success<typeof frames>, Stream.Success<ReturnType<Own["Total"]["watch"]>>>
  >(true);
});

// Only the exposed calls are endpoints.
toHttpApi(Api, { expose: ["Add"] }).api.pipe(HttpApiClient.make, (client) =>
  Effect.map(client, (api) => {
    // @ts-expect-error `Reset` is not exposed
    api.CounterApi.Reset;
  }),
);
