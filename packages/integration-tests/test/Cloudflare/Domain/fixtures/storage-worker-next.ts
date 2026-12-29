import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../../Domain/conformance/storage-app.ts";
import { CrmLive } from "../../../Domain/conformance/storage-model.ts";

/** `DomainStorageWorker`'s next deploy: the same model, in a new process. */
export default class DomainStorageWorkerNext extends Cloudflare.Worker<DomainStorageWorkerNext>()(
  "DomainStorageWorker",
  { main: import.meta.url, env: { DEPLOY: "next" } },
  Effect.gen(function* () {
    return { fetch: yield* app };
  }).pipe(Effect.provide(CrmLive.pipe(Layer.provide(DomainCloudflare.layerDurableObjects())))),
) {}
