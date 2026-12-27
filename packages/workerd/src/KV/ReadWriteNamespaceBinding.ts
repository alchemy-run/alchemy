import { bindingName } from "alchemy/Util/BindingName";
import { makeKVNamespaceHelpers, makeReadWriteKVClient } from "alchemy/Workers/Workerd/KV";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeNativeBinding } from "../internal/NativeBinding.ts";
import type { Namespace } from "./Namespace.ts";
import { ReadWriteNamespace } from "./ReadWriteNamespace.ts";

/** Implementation of the {@link ReadWriteNamespace} binding over the Worker's native KV binding. */
export const ReadWriteNamespaceBinding = Layer.effect(
  ReadWriteNamespace,
  Effect.suspend(() =>
    makeNativeBinding({
      binding: (namespace: Namespace) => ({
        type: "kv_namespace",
        name: bindingName(namespace),
        namespace: namespace.namespaceName,
      }),
      makeClient: (env, name) => makeReadWriteKVClient(makeKVNamespaceHelpers(env, name)),
    }),
  ),
);
