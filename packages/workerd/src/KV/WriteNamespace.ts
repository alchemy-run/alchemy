import * as Binding from "alchemy/Binding";
import type { WriteNamespaceClient } from "alchemy/Workers/Workerd/KV";
import type * as Effect from "effect/Effect";
import type { Namespace } from "./Namespace.ts";

export type { WriteNamespaceClient } from "alchemy/Workers/Workerd/KV";

/**
 * Bind a {@link Namespace} to a Worker and obtain its Effect client:
 * `put` and `delete`.
 *
 * `WriteNamespace` is at once the binding's Context tag, its type, and the
 * callable: `yield* Workerd.KV.WriteNamespace(Sessions)`.
 *
 * @binding
 * @product KV
 * @category Storage & Databases
 */
export interface WriteNamespace extends Binding.Service<
  WriteNamespace,
  "Workerd.KV.WriteNamespace",
  (namespace: Namespace) => Effect.Effect<WriteNamespaceClient>
> {}

export const WriteNamespace = Binding.Service<WriteNamespace>("Workerd.KV.WriteNamespace");
