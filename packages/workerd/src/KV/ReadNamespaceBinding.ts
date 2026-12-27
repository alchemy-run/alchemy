import { bindingName } from "alchemy/Util/BindingName";
import { makeKVNamespaceHelpers, makeReadKVClient } from "alchemy/Workers/Workerd/KV";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeNativeBinding } from "../internal/NativeBinding.ts";
import type { Namespace } from "./Namespace.ts";
import { ReadNamespace } from "./ReadNamespace.ts";

/** Implementation of the {@link ReadNamespace} binding over the Worker's native KV binding. */
export const ReadNamespaceBinding = Layer.effect(
  ReadNamespace,
  Effect.suspend(() =>
    makeNativeBinding({
      binding: (namespace: Namespace) => ({
        type: "kv_namespace",
        name: bindingName(namespace),
        namespace: namespace.namespaceName,
      }),
      makeClient: (env, name) => makeReadKVClient(makeKVNamespaceHelpers(env, name)),
    }),
  ),
);
