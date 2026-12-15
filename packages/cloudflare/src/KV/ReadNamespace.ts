import * as Binding from "alchemy/Binding";
import type { Input } from "alchemy/Input";
import type { ReadNamespaceClient } from "alchemy/Workers/Workerd/KV";
import * as Effect from "effect/Effect";
import type { InstantNamespace } from "./InstantNamespace.ts";
import type { ReadInstantNamespaceClient } from "./InstantNamespaceTypes.ts";
import type { Namespace } from "./Namespace.ts";

/**
 * Bind a {@link Namespace} to a Worker with read access and obtain the
 * Effect-native KV client (`get`, `getWithMetadata`, `list`).
 *
 * `ReadNamespace` is a single identifier that is simultaneously the binding's
 * Context tag, its type, and the callable —
 * `yield* Cloudflare.KV.ReadNamespace(ns)`.
 *
 * Also accepts InstantNamespace, returning a client without metadata or
 * paginated listing options.
 *
 * @binding
 * @product KV
 * @category Storage & Databases
 */
export interface ReadNamespace extends Binding.Service<
  ReadNamespace,
  "Cloudflare.KV.ReadNamespace",
  {
    (namespace: InstantNamespace): Effect.Effect<ReadInstantNamespaceClient>;
    (namespace: Namespace): Effect.Effect<ReadNamespaceClient>;
    (namespace: Namespace | InstantNamespace): Effect.Effect<ReadInstantNamespaceClient>;
  }
> {
  <Req = never>(
    namespace: Input<Namespace> | Effect.Effect<Namespace, never, Req>,
  ): Effect.Effect<ReadNamespaceClient, never, ReadNamespace | Req>;
  <Req = never>(
    namespace:
      | Input<Namespace | InstantNamespace>
      | Effect.Effect<Namespace | InstantNamespace, never, Req>,
  ): Effect.Effect<ReadInstantNamespaceClient, never, ReadNamespace | Req>;
}

export const ReadNamespace = Binding.Service<ReadNamespace>("Cloudflare.KV.ReadNamespace");

export type { ReadNamespaceClient } from "alchemy/Workers/Workerd/KV";
