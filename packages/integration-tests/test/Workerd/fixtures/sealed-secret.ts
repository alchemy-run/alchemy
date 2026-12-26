import * as Workerd from "@alchemy.run/workerd";
import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/** A dummy secret the Worker receives from its env. */
export const SEALED_WORKER_SECRET = "dummy-worker-secret-4703";

const Bucket = WorkerdDocker.VersityBucket("SealedState");
const Pool = WorkerdDocker.SwarmPool("Sealed", { replicas: 1 }).pipe(Layer.provide(Bucket));

/** A Worker whose env holds a secret, which answers whether it received it. */
export default class SealedSecret extends Workerd.Worker<SealedSecret>()(
  "SealedSecret",
  {
    main: import.meta.url,
    name: "sealed",
    env: { API_KEY: Redacted.make(SEALED_WORKER_SECRET) },
  },
  Effect.gen(function* () {
    const env = yield* Workerd.WorkerEnvironment;
    return {
      // A boolean, so a failure never prints the secret.
      fetch: Effect.succeed(
        HttpServerResponse.json({ matches: env.API_KEY === SEALED_WORKER_SECRET }),
      ),
    };
  }).pipe(Effect.provide(Pool)),
) {}
