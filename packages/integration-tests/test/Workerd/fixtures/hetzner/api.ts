import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hostRoutes } from "../host-routes.ts";
import { Default } from "./cluster.ts";

export const Files = Workerd.R2.Bucket("HetznerFiles");

export default class HetznerApi extends Workerd.Worker<HetznerApi>()(
  "HetznerApi",
  { main: import.meta.url, port: 8080 },
  hostRoutes(Files).pipe(
    Effect.provide(Layer.mergeAll(Default, Workerd.R2.ReadWriteBucketBinding)),
  ),
) {}
