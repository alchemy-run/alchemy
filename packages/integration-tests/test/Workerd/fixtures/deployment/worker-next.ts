import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import Counter from "../counter.ts";
import { Pool } from "./pool.ts";

/**
 * A Worker published to the cluster's bucket as a named deployment, with a
 * Durable Object class. `worker.ts` and `worker-next.ts` are the same
 * Worker at two versions of its code.
 */
export default class DeployedWorkerNext extends Workerd.Worker<DeployedWorkerNext>()(
  "DeployedWorker",
  { main: import.meta.url, deployment: true, env: { GREETING: "hello" } },
  Effect.gen(function* () {
    const counters = yield* Counter;
    const env = yield* Workerd.WorkerEnvironment;
    return {
      fetch: Effect.gen(function* () {
        const count = yield* counters.getByName("visits").increment();
        return yield* HttpServerResponse.json({
          version: 2,
          greeting: env.GREETING,
          count,
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Pool)),
) {}
