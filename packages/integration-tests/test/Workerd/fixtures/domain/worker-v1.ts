/**
 * The Domain conformance suite's Worker at the model's next version (see
 * `rebuild` in the conformance suite): the same Worker as `worker.ts`,
 * deployed over it.
 */
import * as DomainWorkerd from "@alchemy.run/domain/Workerd";
import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../../Domain/conformance/app.ts";
import { ConformanceLiveV1, RECEIPT_RETENTION } from "../../../Domain/conformance/model.ts";
import { Pool } from "./pool.ts";

const ModelLive = ConformanceLiveV1.pipe(
  Layer.provide(DomainWorkerd.layerDurableObjects({ retention: { receipts: RECEIPT_RETENTION } })),
  Layer.provide(Workerd.layerObjectHost()),
);

export default class DomainWorkerV1 extends Workerd.Worker<DomainWorkerV1>()(
  "DomainWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    return { fetch: yield* app };
  }).pipe(Effect.provide(Layer.mergeAll(ModelLive, Pool))),
) {}
