import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

/**
 * Many new aggregate instances, each committing its first event, and a
 * projection keyed by its source: every first event reaches a projection key
 * that has never existed (#4029).
 */
export class Created extends Domain.Event("Created", { group: Schema.String }) {}

export class Create extends Domain.Command("Create", {
  input: { id: Schema.String, group: Schema.String },
  events: [Created],
}) {}

export class Item extends Domain.Aggregate("Item", {
  id: Schema.String,
  state: Schema.Struct({}),
  initial: {},
  commands: [Create],
  keyOf: (command) => command.id,
  decide: { Create: (_, { group }) => [new Created({ group })] },
  evolve: { Created: (s) => s },
}) {}

/** How long an item's event took from its commit to the projection's handler. */
export class Lag extends Domain.Event("Lag", { item: Schema.String, millis: Schema.Number }) {}

/** One log per item: the lag of each of its events the projection handled. */
export class Lags extends Domain.Stream("Lags", { key: Item, entries: [Lag] }) {}

/** Keyed by its source: a new item is a new projection key. */
export class Seen extends Domain.Projection("Seen", {
  from: [Item],
  key: Item,
  on: [Created],
  writes: [Lags],
}) {}

const SeenLive = Seen.toLayer(
  Effect.gen(function* () {
    const lags = yield* Lags;
    return Effect.fn(function* (batch) {
      const now = yield* Clock.currentTimeMillis;
      for (const input of batch) {
        yield* lags.append(
          input,
          new Lag({
            item: input.source.id,
            millis: now - DateTime.toEpochMillis(input.envelope.at),
          }),
        );
      }
    });
  }),
);

export class FirstDelivery extends Domain.Model("FirstDelivery", {
  aggregates: [Item],
  projections: [Seen],
  streams: [Lags],
}) {}

const FirstDeliveryLive = FirstDelivery.layer(SeenLive).pipe(
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

/**
 * `POST /run/<group>?n=<items>&concurrency=<n>` creates `n` new items in the
 * group and waits for the projection to catch up with each; `GET /lags/<group>`
 * lists what the projection recorded.
 */
export default class DomainFirstDeliveryWorker extends Cloudflare.Worker<DomainFirstDeliveryWorker>()(
  "DomainFirstDeliveryWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const items = yield* Item;
    const lags = yield* Lags;
    const seen = yield* Seen.Progress;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://localhost");
        const [, action, group] = url.pathname.split("/");
        if (action === "run") {
          const n = Number(url.searchParams.get("n") ?? "150");
          const concurrency = Number(url.searchParams.get("concurrency") ?? "16");
          const started = yield* Clock.currentTimeMillis;
          const receipts = yield* Effect.forEach(
            Array.from({ length: n }, (_, i) => `${group}-${i}`),
            (id) => items.send(new Create({ id, group: group! })),
            { concurrency },
          );
          const sent = yield* Clock.currentTimeMillis;
          yield* Effect.forEach(
            receipts,
            (receipt) =>
              seen
                .caughtUp(receipt, { timeout: "10 minutes" })
                .pipe(
                  Effect.tap(() =>
                    Effect.sync(() =>
                      console.log("[fdt] caught", receipt.stream.split("/")[1], Date.now()),
                    ),
                  ),
                ),
            { concurrency },
          );
          const done = yield* Clock.currentTimeMillis;
          return yield* HttpServerResponse.json({
            sendMs: sent - started,
            totalMs: done - started,
          });
        }
        if (action === "lags") {
          const n = Number(url.searchParams.get("n") ?? "150");
          const all = yield* Effect.forEach(
            Array.from({ length: n }, (_, i) => `${group}-${i}`),
            (id) =>
              Effect.map(lags.list(Item.ref(id)), ({ entries }) =>
                entries.map((e) => e.event.millis),
              ),
            { concurrency: 16 },
          );
          return yield* HttpServerResponse.json(all.flat());
        }
        return HttpServerResponse.text("Not Found", { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(FirstDeliveryLive)),
) {}
