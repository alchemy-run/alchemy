/**
 * The Domain conformance suite's Worker: it serves the model's Api, and
 * hosts every class of the model as Durable Object classes of its own.
 */
import * as DomainWorkerd from "@alchemy.run/domain/Workerd";
import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../../Domain/conformance/app.ts";
import { ConformanceLive, RECEIPT_RETENTION } from "../../../Domain/conformance/model.ts";
import { Pool } from "./pool.ts";

const ModelLive = ConformanceLive.pipe(
  Layer.provide(DomainWorkerd.layerDurableObjects({ retention: { receipts: RECEIPT_RETENTION } })),
  Layer.provide(Workerd.layerObjectHost()),
);

export default class DomainWorker extends Workerd.Worker<DomainWorker>()(
  "DomainWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    return { fetch: yield* app };
  }).pipe(Effect.provide(Layer.mergeAll(ModelLive, Pool))),
) {}
