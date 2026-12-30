import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { GrantsDataset } from "./grants.ts";

/** `grants-read-write.ts`'s Worker with its write binding removed. */
export default class GrantsWorker extends Cloudflare.Worker<GrantsWorker>()(
  "BraintrustGrantsWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const dataset = yield* GrantsDataset;
    yield* Braintrust.ReadDataset(dataset);
    return { fetch: Effect.succeed(HttpServerResponse.text("ok")) };
  }).pipe(Effect.provide(Braintrust.ReadDatasetHttp)),
) {}
