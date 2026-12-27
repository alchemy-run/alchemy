import { bindingName } from "alchemy/Util/BindingName";
import { makeKVNamespaceHelpers as makeWorkerdKVNamespaceHelpers } from "alchemy/Workers/Workerd/KV";
import * as Effect from "effect/Effect";
import { Worker, WorkerEnvironment } from "../Workers/Worker.ts";
import type { InstantNamespace } from "./InstantNamespace.ts";
import type { Namespace } from "./Namespace.ts";

/**
 * Shared scaffolding for the Worker-binding implementations of the KV
 * services.
 *
 * Resolves the {@link WorkerEnvironment} and host {@link Worker}, registers
 * the `kv_namespace` binding at deploy time, then delegates to `makeClient`
 * with the shared {@link makeKVNamespaceHelpers} to build the
 * read/write/read-write client.
 */
export const makeKVNamespaceBinding = <Client>(options: {
  makeClient: (helpers: ReturnType<typeof makeKVNamespaceHelpers>) => Client;
}) =>
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;

    return Effect.fn(function* (namespace: Namespace | InstantNamespace) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* host.bind`${namespace}`({
          bindings: [
            {
              type: "kv_namespace",
              name: bindingName(namespace),
              namespaceId: namespace.namespaceId,
            },
          ],
        });
      }

      return options.makeClient(makeKVNamespaceHelpers(env, namespace));
    });
  });

/** Primitives shared by the read and write halves of the binding client. */
export const makeKVNamespaceHelpers = (
  env: Record<string, any>,
  namespace: Namespace | InstantNamespace,
) => makeWorkerdKVNamespaceHelpers(env, bindingName(namespace));
