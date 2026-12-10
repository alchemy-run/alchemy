import * as Binding from "alchemy/Binding";
import type { ReadWriteNamespaceClient } from "alchemy/Workers/Workerd/KV";
import type * as Effect from "effect/Effect";
import type { Namespace } from "./Namespace.ts";

export type { ReadWriteNamespaceClient } from "alchemy/Workers/Workerd/KV";

/**
 * Bind a {@link Namespace} to a Worker and obtain its Effect client:
 * `get`, `getWithMetadata`, `list`, `put` and `delete`.
 *
 * `ReadWriteNamespace` is at once the binding's Context tag, its type, and the
 * callable: `yield* Workerd.KV.ReadWriteNamespace(Sessions)`.
 *
 * @binding
 * @product KV
 * @category Storage & Databases
 */
export interface ReadWriteNamespace extends Binding.Service<
  ReadWriteNamespace,
  "Workerd.KV.ReadWriteNamespace",
  (namespace: Namespace) => Effect.Effect<ReadWriteNamespaceClient>
> {}

export const ReadWriteNamespace = Binding.Service<ReadWriteNamespace>(
  "Workerd.KV.ReadWriteNamespace",
);
