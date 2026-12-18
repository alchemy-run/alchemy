import * as Docker from "@alchemy.run/docker";
import { Random } from "alchemy/Random";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { bindEnvOutputs, echoEnv, envValues } from "../../EnvValues.ts";

/**
 * Effect-native swarm service whose `env` holds every {@link envValues} case.
 * Every request echoes the raw `process.env` value of each key, and the
 * Outputs bound in init.
 */
export default class EnvService extends Docker.Service<EnvService>()(
  "DockerEnvService",
  {
    main: import.meta.filename,
    port: 3000,
    ports: [{ internal: 3000 }],
    replicas: 1,
    env: envValues,
  },
  Effect.gen(function* () {
    const random = yield* Random("EnvBoundRandom", { bytes: 4 });
    const bound = yield* bindEnvOutputs(random.text);
    return {
      fetch: Effect.gen(function* () {
        return yield* HttpServerResponse.json({ env: yield* echoEnv, bound: yield* bound });
      }).pipe(Effect.orDie),
    };
  }),
) {}
