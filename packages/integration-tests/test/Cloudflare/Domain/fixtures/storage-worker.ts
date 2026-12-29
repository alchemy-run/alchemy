import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../../Domain/conformance/storage-app.ts";
import { CrmLive } from "../../../Domain/conformance/storage-model.ts";

/** The storage benchmark's front, with the CRM model on Durable Objects. */
export default class DomainStorageWorker extends Cloudflare.Worker<DomainStorageWorker>()(
  "DomainStorageWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    return { fetch: yield* app };
  }).pipe(Effect.provide(CrmLive.pipe(Layer.provide(DomainCloudflare.layerDurableObjects())))),
) {}
