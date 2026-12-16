import { Task } from "@alchemy.run/aws/ECS/Task";
import { Random } from "alchemy/Random";
import * as Effect from "effect/Effect";
import { bindEnvOutputs, echoEnv, envValues } from "../../../EnvValues.ts";

/** Prefix of the stdout line carrying the echoed env values as JSON. */
export const ENV_MARKER = "ALCHEMY_ENV_VALUES ";

/**
 * One-shot task whose `env` holds every {@link envValues} case, plus two
 * values bound in Construction, one of them `Redacted`. It prints what it
 * reads as one JSON line; the test reads it back from the task's log group.
 */
export class EnvTask extends Task<EnvTask>()("EcsEnvTask") {}

export default EnvTask.make(
  {
    main: import.meta.filename,
    cpu: 256,
    memory: 512,
    runtimePlatform: {
      cpuArchitecture: "ARM64",
      operatingSystemFamily: "LINUX",
    },
    env: envValues,
  },
  Effect.gen(function* () {
    const random = yield* Random("EcsEnvBoundRandom", { bytes: 4 });
    const bound = yield* bindEnvOutputs(random.text);
    return {
      run: Effect.gen(function* () {
        const values = yield* echoEnv;
        console.log(`${ENV_MARKER}${JSON.stringify({ values, bound: yield* bound })}`);
      }),
    };
  }),
);
