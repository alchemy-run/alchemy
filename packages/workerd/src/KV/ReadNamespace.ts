import * as Binding from "alchemy/Binding";
import type { ReadNamespaceClient } from "alchemy/Workers/Workerd/KV";
import type * as Effect from "effect/Effect";
import type { Namespace } from "./Namespace.ts";

export type { ReadNamespaceClient } from "alchemy/Workers/Workerd/KV";

/**
 * Bind a {@link Namespace} to a Worker and obtain its Effect client:
 * `get`, `getWithMetadata` and `list`.
 *
 * `ReadNamespace` is at once the binding's Context tag, its type, and the
 * callable: `yield* Workerd.KV.ReadNamespace(Sessions)`.
 *
 * @binding
 * @product KV
 * @category Storage & Databases
 */
export interface ReadNamespace extends Binding.Service<
  ReadNamespace,
  "Workerd.KV.ReadNamespace",
  (namespace: Namespace) => Effect.Effect<ReadNamespaceClient>
> {}

export const ReadNamespace = Binding.Service<ReadNamespace>("Workerd.KV.ReadNamespace");
