import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hostRoutes } from "../host-routes.ts";
import { Default } from "./cluster.ts";

export const Files = Workerd.R2.Bucket("RailwayFiles");

/** A Worker with a Durable Object class and an R2 bucket, on a Railway Service. */
export default class RailwayApi extends Workerd.Worker<RailwayApi>()(
  "RailwayApi",
  { main: import.meta.url },
  hostRoutes(Files).pipe(
    Effect.provide(Layer.mergeAll(Default, Workerd.R2.ReadWriteBucketBinding)),
  ),
) {}
