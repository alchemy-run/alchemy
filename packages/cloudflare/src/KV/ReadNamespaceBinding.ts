import { makeReadKVClient } from "alchemy/Workers/Workerd/KV";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeKVNamespaceBinding } from "./NamespaceBinding.ts";
import { ReadNamespace } from "./ReadNamespace.ts";

/**
 * Implementation of the {@link ReadNamespace} binding that uses a Worker
 * binding.
 */
export const ReadNamespaceBinding = Layer.effect(
  ReadNamespace,
  Effect.suspend(() => makeKVNamespaceBinding({ makeClient: makeReadKVClient })),
);

export { makeReadKVClient } from "alchemy/Workers/Workerd/KV";
