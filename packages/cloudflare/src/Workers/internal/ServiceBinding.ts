import * as Effect from "effect/Effect";
import type { Worker } from "../Worker.ts";
import type { WorkerEntrypointOptions } from "../WorkerEntrypoint.ts";

/**
 * The `env` name of a service binding from an Effect Worker's typed client
 * (`bindWorker`, `RpcWorker.bind`): the target's logical id, plus the
 * entrypoint when one is named, so one Worker can bind several entrypoints
 * of the same target.
 */
export const serviceBindingName = (logicalId: string, entrypoint: string | undefined) =>
  entrypoint === undefined ? logicalId : `${logicalId}_${entrypoint}`;

/**
 * Declare a service binding from `host` to `target`'s default or named
 * entrypoint, and return the binding's `env` name. Each entrypoint is its
 * own binding (bindings are keyed by their id), so binding the default and
 * a named entrypoint of one Worker keeps both.
 */
export const declareServiceBinding = Effect.fn(function* (
  host: Worker,
  target: Worker,
  options: WorkerEntrypointOptions | undefined,
  bindingName?: string,
) {
  const entrypoint = options?.entrypoint;
  const name = bindingName ?? serviceBindingName(target.LogicalId, entrypoint);
  const bind =
    bindingName !== undefined
      ? host.bind`${target}#binding#${bindingName}`
      : entrypoint === undefined
        ? host.bind`${target}`
        : host.bind`${target}#${entrypoint}`;
  yield* bind({
    bindings: [
      {
        type: "service",
        name,
        service: target.workerName,
        ...(entrypoint === undefined ? {} : { entrypoint }),
        ...(options?.props === undefined ? {} : { props: options.props }),
      },
    ],
  });
  return name;
});
