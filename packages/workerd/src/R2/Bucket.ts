import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { resolveName } from "../internal/Named.ts";
import type { Providers } from "../Providers.ts";

export interface BucketProps {
  /**
   * The bucket's name. Workers that bind the same name share the bucket,
   * and a bucket given another name starts empty.
   * @default a name from the stack, stage and logical id
   */
  name?: string;
}

export interface Bucket extends Resource<
  "Workerd.R2.Bucket",
  BucketProps,
  {
    /** The bucket's name, as every Worker that binds it names it. */
    bucketName: string;
  },
  never,
  Providers
> {}

/**
 * An R2 bucket on a workerd pool: object storage Workers reach through a
 * binding. workerd stores each R2 object as one object of the cluster's own
 * bucket, with the same key and content headers, so every node sees the
 * same objects and other tools can read them there.
 *
 * A bucket is a name: it exists once a Worker that binds it is deployed,
 * and its objects stay in the cluster's bucket when the resource is removed.
 *
 * ### Creating a bucket
 * **Example:** A bucket for uploads
 * ```typescript
 * export const Uploads = Workerd.R2.Bucket("Uploads");
 * ```
 *
 * ### Reading and writing objects
 * **Example:** Binding it in a Worker
 * ```typescript
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const uploads = yield* Workerd.R2.ReadWriteBucket(Uploads);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* uploads.put("hello.txt", "Hello, world!");
 *         const object = yield* uploads.get("hello.txt");
 *         return HttpServerResponse.text(object ? yield* object.text() : "missing");
 *       }),
 *     };
 *   }).pipe(Effect.provide(Workerd.R2.ReadWriteBucketBinding)),
 * ) {}
 * ```
 *
 * @resource
 * @product R2
 * @category Storage & Databases
 */
export const Bucket = Resource<Bucket>("Workerd.R2.Bucket");

export const BucketProvider = () =>
  Provider.succeed(Bucket, {
    stables: ["bucketName"],
    // A name is the resource's identity: given another, it is another one.
    diff: ({ news, output }) =>
      Effect.sync(() =>
        output !== undefined &&
        isResolved(news) &&
        news.name !== undefined &&
        news.name !== output.bucketName
          ? ({ action: "replace" } as const)
          : undefined,
      ),
    reconcile: ({ id, news, output }) =>
      resolveName({ id, given: news.name, current: output?.bucketName }).pipe(
        Effect.map((bucketName) => ({ bucketName })),
      ),
    delete: () => Effect.void,
  });
