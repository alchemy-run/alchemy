# What belongs in a model, and what to use beside it

Decide this before modeling. A model is for the part of the app that has rules. The rest of the app sits beside it, in the same server package and the same Worker.

More: [When to use Domain](https://alchemy.run/domain/when-to-use).

## Sort each requirement

Ask one question of every requirement: can a write be wrong? "A withdrawal can't exceed the balance" can, so it's a command on an aggregate. "A customer can change their display name" can't, so it's a row in a table.

Domain is for transactional business software: banking, orders and payments, bookings, inventory, subscriptions, approvals, marketplaces, multiplayer and collaborative apps. Put a requirement in the model when it is one of these:

- **Transactional data and views derived from it.** A record of things that happened, and screens that summarize it.
- **A business rule.** A write that can be wrong and costs something when it is.
- **Coordination.** Steps across people and systems that wait, time out or have to be undone.
- **Live shared state.** One thing several people or agents watch and act on.

Leave it out when it is content or settings anyone with access may overwrite, a control loop or telemetry written many times a second, a pipeline of steps with no state to protect (a plain Effect workflow), or a question across everything (analytics, search, reports).

Tell the user where you put each requirement and why, before you write code. Don't model a plain record to keep the app uniform, and don't move a rule into a route to save a command.

More: [When to use Domain: Where it fits](https://alchemy.run/domain/when-to-use#where-it-fits), [What to keep outside the model](https://alchemy.run/domain/when-to-use#what-to-keep-outside-the-model).

## Say what the model costs

Say these when the user is choosing, in their own terms. Every change is a command with its events and rejections. A view answers about one key, with no search, join or sort across keys. Reads are a moment behind writes unless they pass a receipt. One instance takes one command at a time. Events stay in the shape they were recorded.

```ts
// a read that must include the caller's own write passes the receipt
const receipt = yield* bank.DepositMoney({ accountId, amount: 500 });
const summary = yield* bank.AccountSummary.get(accountId, { atLeast: receipt });
```

More: [When to use Domain: What it costs](https://alchemy.run/domain/when-to-use#what-it-costs).

## Search, filters, sorting and reports

A question across keys is never a view, and never a loop over views. A projection writes the model's events to a store built for the question, keyed by `stream:seq` so a replay writes the same row:

```ts
// packages/domain/src/Ledger/Ledger.projection.ts
export const LedgerLive = Ledger.toLayer(
  Effect.gen(function* () {
    const store = yield* LedgerStore;   // a port: D1 in the server, memory in a story
    return Effect.fn(function* (batch) {
      yield* store.record(batch.map(({ key, event, envelope }) => ({
        id: `${envelope.stream}:${envelope.seq}`,
        accountId: key.id, kind: event._tag, amount: event.amount,
      })));
    });
  }),
);
```

A query serves the store to clients. Its handler checks the caller and limits the rows:

```ts
// packages/domain/src/Ledger/LargeWithdrawals.query.ts
return Effect.fn(function* ({ min }, page) {
  const actor = yield* CurrentActor;
  return yield* store.largeWithdrawals({ min, branchId: actor.branchId }, page);
});
```

Full-text search and a warehouse are the same shape with another store behind the port. Use a policy, not a projection, for what must happen once per new event (an email, a call to a partner): a policy never replays.

More: [When to use Domain: Search, filter and report from a database](https://alchemy.run/domain/when-to-use#search-filter-and-report-from-a-database), [Projection](https://alchemy.run/domain/projection), [Query](https://alchemy.run/domain/query).

## Plain records and your own routes

A record with no rules is a table and an Effect `HttpApi` in the server package. Add the model's endpoints to the same `HttpApi` as a group, so one API and one OpenAPI document serve both:

```ts
// packages/server/src/PublicApi.ts
export const BankHttp = DomainHttp.toHttpApi(CustomerApi, {
  expose: ["DepositMoney", "AccountSummary.get"],
});

export class PublicApi extends HttpApi.make("PublicApi")
  .add(BankHttp.group.prefix("/bank"))   // the model's commands and reads
  .add(Branches) {}                      // your own HttpApiGroup, over a table

export const PublicApiLive = HttpApiBuilder.layer(PublicApi, { openapiPath: "/openapi.json" }).pipe(
  Layer.provide([BankHttp.layerFor(PublicApi), BranchesLive]),
);
```

Declare each endpoint of your own group as its own `HttpApiEndpoint` const, then the group, then the api.

More: [When to use Domain: Keep plain records in a table](https://alchemy.run/domain/when-to-use#keep-plain-records-in-a-table), [Plain HTTP and OpenAPI](https://alchemy.run/domain/http-api).

## One Worker for both

The Worker routes by path: the model's Api on one prefix, with its typed client and live reads, and your `HttpApi` on the rest. Build the router once, in the Worker's outer Effect:

```ts
// packages/server/src/BankWorker.ts
const customerApi = yield* CustomerApi;
const publicApi = yield* HttpRouter.toHttpEffect(PublicApiLive.pipe(Layer.provide(Http.Platform)));
return {
  fetch: Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const path = new URL(request.url, "http://localhost").pathname;
    if (path.startsWith("/api")) return yield* customerApi.fetch;
    return yield* publicApi;
  }),
};
```

An Effect RPC server of your own mounts the same way, on its own path. `Http` is `alchemy/Http`.

More: [When to use Domain: Serve both from one Worker](https://alchemy.run/domain/when-to-use#serve-both-from-one-worker), [Api: Serve it](https://alchemy.run/domain/api#serve-it).

## A route that needs a rule

Your own route never writes the model's data, and never reads an aggregate's storage. It sends a command or reads a view through `clientInProcess`, passing the caller's headers so the middleware sees who is asking:

```ts
const bank = yield* CustomerApi.clientInProcess;   // per request, in Effect.scoped
const summary = yield* bank.AccountSummary.get(params.id, { headers: request.headers });
```

More: [When to use Domain: Call the model from your own routes](https://alchemy.run/domain/when-to-use#call-the-model-from-your-own-routes), [Api: Call it in process](https://alchemy.run/domain/api#call-it-in-process).

## Files, clicks and other systems' data

A file goes in a Bucket, and the event records its key. Clicks, metrics and logs go to a Queue or an analytics store, because nothing decides on them. Data another system owns stays there: the model calls it through an external system, and its webhooks arrive as commands.

```ts
export class ReceiptAttached extends Domain.Event("ReceiptAttached", {
  key: Schema.String,   // the object's key in the Bucket, never its bytes
}) {}
```

More: [When to use Domain: What to keep outside the model](https://alchemy.run/domain/when-to-use#what-to-keep-outside-the-model), [External System](https://alchemy.run/domain/external-system).
