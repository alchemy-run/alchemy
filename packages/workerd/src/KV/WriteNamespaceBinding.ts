import { bindingName } from "alchemy/Util/BindingName";
import { makeKVNamespaceHelpers, makeWriteKVClient } from "alchemy/Workers/Workerd/KV";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeNativeBinding } from "../internal/NativeBinding.ts";
import type { Namespace } from "./Namespace.ts";
import { WriteNamespace } from "./WriteNamespace.ts";

/** Implementation of the {@link WriteNamespace} binding over the Worker's native KV binding. */
export const WriteNamespaceBinding = Layer.effect(
  WriteNamespace,
  Effect.suspend(() =>
    makeNativeBinding({
      binding: (namespace: Namespace) => ({
        type: "kv_namespace",
        name: bindingName(namespace),
        namespace: namespace.namespaceName,
      }),
      makeClient: (env, name) => makeWriteKVClient(makeKVNamespaceHelpers(env, name)),
    }),
  ),
);
