/**
 * Type-level regressions for `toHttpApi` (#3850): each published call is an
 * endpoint with its own request and response types, so `HttpApiClient` over
 * the published `api` answers with what the Api's own client answers.
 */
import * as Domain from "@alchemy.run/domain";
import { toHttpApi } from "@alchemy.run/domain/Http";
import * as Effect from "effect/Effect";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import type * as HttpClient from "effect/http/HttpClient";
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

/** A query with no input, that waits for a view. */
class Count extends Domain.Query("Count", { success: Schema.Int, waitsFor: [Total] }) {}

class Noted extends Domain.Event("Noted", { amount: Schema.Int }) {}
class Notes extends Domain.Stream("Notes", { key: Counter, entries: [Noted] }) {}
class NotesWriter extends Domain.Projection("NotesWriter", {
  from: [Counter],
  key: Counter,
  on: [Added],
  writes: [Notes],
}) {}

class Model extends Domain.Model("Counters", {
  aggregates: [Counter],
  views: [Total],
  streams: [Notes],
  projections: [NotesWriter],
  queries: [Largest, Count],
}) {}
class Api extends Domain.Api("CounterApi", { model: Model }) {}

/** The Api's own client, which the HTTP client must agree with. */
type Own = Effect.Success<typeof Api.clientInProcess>;

const http = toHttpApi(Api, {
  expose: [
    "Add",
    "Reset",
    "Largest",
    "Count",
    "Total.get",
    "Total.snapshot",
    "Total.list",
    "Total.watch",
    "Total.events",
    "Notes.peek",
    "Notes.list",
    "Notes.watch",
    "Notes.events",
  ],
});

// A call requires nothing of its own: only the HttpClient the client is made with.
export const calls: Effect.Effect<void, unknown, HttpClient.HttpClient> = Effect.gen(function* () {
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

  // A query without input takes an empty one; one that waits can time out.
  const count = yield* client.CounterApi.Count({ payload: { input: {} } });
  assertType<Equals<typeof count, number>>(true);
  const late = yield* Effect.flip(client.CounterApi.Count({ payload: { input: {} } }));
  assertType<
    Equals<Extract<typeof late, { readonly _tag: "ConsistencyTimeout" }>, Domain.ConsistencyTimeout>
  >(true);

  // A view's reads take the key as a path parameter, and what they wait for as the query.
  const total = yield* client.CounterApi["Total.get"]({ params: { key: "a" }, query: {} });
  assertType<Equals<typeof total, Effect.Success<ReturnType<Own["Total"]["get"]>>>>(true);
  const snapshot = yield* client.CounterApi["Total.snapshot"]({
    params: { key: "a" },
    query: { stream: added.stream, version: added.version },
  });
  assertType<Equals<typeof snapshot, Effect.Success<ReturnType<Own["Total"]["snapshot"]>>>>(true);
  // Its rejections are the endpoint's typed failures.
  const hidden = yield* Effect.flip(
    client.CounterApi["Total.get"]({ params: { key: "a" }, query: {} }),
  );
  assertType<Equals<Extract<typeof hidden, { readonly _tag: "Hidden" }>, typeof Hidden.Type>>(true);

  // `list` pages with its query.
  const listed = yield* client.CounterApi["Total.list"]({
    params: { key: "a" },
    query: { order: "desc", take: 10, after: 3 },
  });
  assertType<Equals<(typeof listed)["cursor"], number | null>>(true);
  assertType<
    Equals<(typeof listed)["entries"][number]["state"], { readonly total: number } | null>
  >(true);
  assertType<Equals<(typeof listed)["entries"][number]["event"], Added>>(true);

  // A live read answers with a Stream of the frames the Api's own `watch` streams.
  const frames = yield* client.CounterApi["Total.watch"]({ params: { key: "a" } });
  assertType<
    Equals<Stream.Success<typeof frames>, Stream.Success<ReturnType<Own["Total"]["watch"]>>>
  >(true);
  // `events` resumes after a cursor.
  const events = yield* client.CounterApi["Total.events"]({
    params: { key: "a" },
    query: { after: 3 },
  });
  type ViewEvent = Exclude<Stream.Success<typeof events>, Domain.Read.CaughtUp>;
  assertType<Equals<ViewEvent["event"], Added>>(true);

  // A stream's reads: `peek` is its latest entry.
  const latest = yield* client.CounterApi["Notes.peek"]({ params: { key: "a" }, query: {} });
  assertType<Equals<NonNullable<typeof latest>["event"], typeof Noted.Type>>(true);
  const notes = yield* client.CounterApi["Notes.list"]({ params: { key: "a" }, query: {} });
  assertType<Equals<(typeof notes)["entries"][number]["event"], typeof Noted.Type>>(true);
  const watched = yield* client.CounterApi["Notes.watch"]({ params: { key: "a" } });
  assertType<
    Equals<NonNullable<Stream.Success<typeof watched>["state"]>["event"], typeof Noted.Type>
  >(true);
  const appended = yield* client.CounterApi["Notes.events"]({ params: { key: "a" }, query: {} });
  type StreamEvent = Exclude<Stream.Success<typeof appended>, Domain.Read.CaughtUp>;
  assertType<Equals<StreamEvent["event"], typeof Noted.Type>>(true);
});

// Only the exposed calls are endpoints.
toHttpApi(Api, { expose: ["Add"] }).api.pipe(HttpApiClient.make, (client) =>
  Effect.map(client, (api) => {
    // @ts-expect-error `Reset` is not exposed
    api.CounterApi.Reset;
  }),
);
