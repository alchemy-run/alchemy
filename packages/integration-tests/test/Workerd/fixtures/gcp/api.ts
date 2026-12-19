import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hostRoutes } from "../host-routes.ts";
import { Default } from "./cluster.ts";

export const Files = Workerd.R2.Bucket("GcpFiles");

/** A Worker with a Durable Object class and an R2 bucket, on Compute Engine VMs. */
export default class GcpApi extends Workerd.Worker<GcpApi>()(
  "GcpApi",
  { main: import.meta.url, port: 8080 },
  hostRoutes(Files).pipe(
    Effect.provide(Layer.mergeAll(Default, Workerd.R2.ReadWriteBucketBinding)),
  ),
) {}
