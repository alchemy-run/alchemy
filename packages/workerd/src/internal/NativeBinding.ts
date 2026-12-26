/**
 * The scaffolding every native binding shares: resolve the Worker being
 * constructed and its environment, record the binding on the Worker while
 * deploying, and build the client over the binding's name in `env`.
 *
 * @internal
 */
import type { Input } from "alchemy/Input";
import { bindingName } from "alchemy/Util/BindingName";
import * as Effect from "effect/Effect";
import { Worker, WorkerEnvironment } from "../Worker.ts";
import type { WorkerBinding } from "../WorkerBinding.ts";

/** A binding as a capability records it: its fields may still be Outputs. */
export type PendingBinding = {
  [Binding in WorkerBinding as Binding["type"]]: {
    [Field in keyof Binding]: Field extends "type" | "name"
      ? Binding[Field]
      : Input<Binding[Field]>;
  };
}[WorkerBinding["type"]];

export const makeNativeBinding = <
  Resource extends { readonly LogicalId: string },
  Client,
>(options: {
  /** The binding the capability records on its host Worker. */
  readonly binding: (resource: Resource) => PendingBinding;
  /** The client over the binding named `name` in `env`. */
  readonly makeClient: (env: Record<string, any>, name: string) => Client;
}) =>
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;

    return Effect.fn(function* (resource: Resource) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* host.bind`${resource}`({ bindings: [options.binding(resource) as WorkerBinding] });
      }
      return options.makeClient(env, bindingName(resource));
    });
  });
