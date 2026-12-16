import * as Output from "alchemy/Output";
import { makeR2BucketHelpers } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import { Worker, WorkerEnvironment } from "../Workers/Worker.ts";
import type { BindingNameOptions } from "../Workers/WorkerBinding.ts";
import type { Bucket } from "./Bucket.ts";

/**
 * Shared scaffolding for the Worker-binding implementations of the R2 services.
 *
 * Resolves the {@link WorkerEnvironment} and host {@link Worker}. Registers
 * the `r2_bucket` binding at deploy time only when no explicit binding name
 * is given; a named client uses the existing `Worker.env` entry instead.
 * Delegates to `makeClient` with shared helpers for read/write clients.
 */
export const makeBucketBinding = <Client>(options: {
  makeClient: (helpers: ReturnType<typeof makeHelpers>) => Client;
}) =>
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;

    return Effect.fn(function* (bucket: Bucket, binding?: BindingNameOptions) {
      if (!globalThis.__ALCHEMY_RUNTIME__ && binding === undefined) {
        yield* host.bind`${bucket}`({
          bindings: [
            {
              type: "r2_bucket",
              name: bucket.LogicalId,
              bucketName: bucket.bucketName,
              jurisdiction: bucket.jurisdiction.pipe(
                Output.map((jurisdiction) =>
                  jurisdiction === "default" ? undefined : jurisdiction,
                ),
              ),
            },
          ],
        });
      }

      return options.makeClient(makeHelpers(env, bucket, binding?.binding));
    });
  });

export { fromRuntimeError, makeR2ObjectWrappers } from "alchemy/Workers/Workerd/R2";

export const makeHelpers = (env: Record<string, any>, bucket: Bucket, binding?: string) =>
  makeR2BucketHelpers(env, binding ?? bucket.LogicalId);
