import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CountersLive, serve } from "./counter-model.ts";

export const ParentStack = Context.Reference<string>("DomainCounterPreview/ParentStack", {
  defaultValue: () => "",
});

export default class DomainCounterPreview extends Cloudflare.Worker<DomainCounterPreview>()(
  "DomainCounterPreview",
  Effect.gen(function* () {
    const stack = yield* ParentStack;
    const parent = yield* Cloudflare.Worker.ref("DomainCounterWorker", { stack });
    return { main: import.meta.url, preview: { of: parent } };
  }),
  serve("unrestricted").pipe(
    Effect.provide(CountersLive.pipe(Layer.provide(DomainCloudflare.layerDurableObjects()))),
  ),
) {}
