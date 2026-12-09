import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { pipelinesRoutes } from "./routes.ts";

/** `WritePipelines` on a token the deploy mints, granted `Pipelines Write` only. */
export default class PipelinesWriteWorker extends Cloudflare.Worker<PipelinesWriteWorker>()(
  "PipelinesWriteWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.Pipelines.WritePipelines();
    return { fetch: pipelinesRoutes(write, write) };
  }).pipe(Effect.provide(Cloudflare.Pipelines.WritePipelinesHttp)),
) {}
