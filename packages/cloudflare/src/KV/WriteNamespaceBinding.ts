import { makeWriteKVClient } from "alchemy/Workers/Workerd/KV";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeKVNamespaceBinding } from "./NamespaceBinding.ts";
import { WriteNamespace } from "./WriteNamespace.ts";

/**
 * Implementation of the {@link WriteNamespace} binding that uses a Worker
 * binding.
 */
export const WriteNamespaceBinding = Layer.effect(
  WriteNamespace,
  Effect.suspend(() => makeKVNamespaceBinding({ makeClient: makeWriteKVClient })),
);

export { makeWriteKVClient } from "alchemy/Workers/Workerd/KV";
