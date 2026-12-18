import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hostRoutes } from "../host-routes.ts";
import { Default } from "./cluster.ts";

export const Files = Workerd.R2.Bucket("Ec2Files");

/** A Worker with a Durable Object class and an R2 bucket, on EC2 instances. */
export default class Ec2Api extends Workerd.Worker<Ec2Api>()(
  "Ec2Api",
  { main: import.meta.url, port: 8080 },
  hostRoutes(Files).pipe(
    Effect.provide(Layer.mergeAll(Default, Workerd.R2.ReadWriteBucketBinding)),
  ),
) {}
