import * as DomainDbos from "@alchemy.run/domain/DBOS";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../Domain/conformance/app.ts";
import {
  ConformanceLive,
  ConformanceLiveV1,
  RECEIPT_RETENTION,
} from "../../Domain/conformance/model.ts";
import { serve } from "./serve.ts";

serve((version) => {
  const model = version === 0 ? ConformanceLive : ConformanceLiveV1;
  const live = model.pipe(
    Layer.provide(DomainDbos.layerDurableObjects({ retention: { receipts: RECEIPT_RETENTION } })),
  );
  return Effect.flatMap(Layer.build(live), (services) => Effect.provideContext(app, services));
});
