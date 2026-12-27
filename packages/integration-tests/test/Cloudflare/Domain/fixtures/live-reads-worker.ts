import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Counting, CountingApi, SessionLive, Total } from "./live-reads.ts";

const CountingLive = Layer.merge(
  SessionLive,
  Counting.layer(Total.toLayer(Effect.succeed(() => Effect.void))),
).pipe(Layer.provide(DomainCloudflare.layerDurableObjects()));

export default class LiveReadsExpiryWorker extends Cloudflare.Worker<LiveReadsExpiryWorker>()(
  "LiveReadsExpiryWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* CountingApi;
    return { fetch: api.fetch };
  }).pipe(Effect.provide(CountingLive)),
) {}
