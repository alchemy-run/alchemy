import { makeReadWriteKVClient } from "alchemy/Workers/Workerd/KV";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeKVNamespaceBinding } from "./NamespaceBinding.ts";
import { ReadWriteNamespace } from "./ReadWriteNamespace.ts";

/**
 * Implementation of the {@link ReadWriteNamespace} binding that uses a
 * Worker binding.
 */
export const ReadWriteNamespaceBinding = Layer.effect(
  ReadWriteNamespace,
  Effect.suspend(() => makeKVNamespaceBinding({ makeClient: makeReadWriteKVClient })),
);

export { makeReadWriteKVClient } from "alchemy/Workers/Workerd/KV";
