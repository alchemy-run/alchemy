import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { pipelinesRoutes } from "./routes.ts";

/** `ReadPipelines` on a token the deploy mints, granted `Pipelines Read` only. */
export default class PipelinesReadWorker extends Cloudflare.Worker<PipelinesReadWorker>()(
  "PipelinesReadWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    return { fetch: pipelinesRoutes(yield* Cloudflare.Pipelines.ReadPipelines()) };
  }).pipe(Effect.provide(Cloudflare.Pipelines.ReadPipelinesHttp)),
) {}
