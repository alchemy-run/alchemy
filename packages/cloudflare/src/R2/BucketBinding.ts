import * as Output from "alchemy/Output";
import { bindingName } from "alchemy/Util/BindingName";
import { makeR2BucketHelpers } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import { Worker, WorkerEnvironment } from "../Workers/Worker.ts";
import type { Bucket } from "./Bucket.ts";

/**
 * Shared scaffolding for the Worker-binding implementations of the R2 services.
 *
 * Resolves the {@link WorkerEnvironment} and host {@link Worker}, registers the
 * `r2_bucket` binding at deploy time, then delegates to `makeClient` with the
 * shared {@link Helpers} to build the read/write/read-write client.
 */
export const makeBucketBinding = <Client>(options: {
  makeClient: (helpers: ReturnType<typeof makeHelpers>) => Client;
}) =>
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;

    return Effect.fn(function* (bucket: Bucket) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* host.bind`${bucket}`({
          bindings: [
            {
              type: "r2_bucket",
              name: bindingName(bucket),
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

      return options.makeClient(makeHelpers(env, bucket));
    });
  });

export { fromRuntimeError, makeR2ObjectWrappers } from "alchemy/Workers/Workerd/R2";

export const makeHelpers = (env: Record<string, any>, bucket: Bucket) =>
  makeR2BucketHelpers(env, bindingName(bucket));
