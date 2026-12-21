import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { GrantsDataset } from "./grants.ts";

/** A Worker that reads and writes one dataset. `grants-read.ts` is the same Worker without the write binding. */
export default class GrantsWorker extends Cloudflare.Worker<GrantsWorker>()(
  "BraintrustGrantsWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const dataset = yield* GrantsDataset;
    yield* Braintrust.ReadDataset(dataset);
    yield* Braintrust.WriteDataset(dataset);
    return { fetch: Effect.succeed(HttpServerResponse.text("ok")) };
  }).pipe(Effect.provide(Layer.mergeAll(Braintrust.ReadDatasetHttp, Braintrust.WriteDatasetHttp))),
) {}
