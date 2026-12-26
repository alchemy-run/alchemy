import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { toFqn } from "alchemy/FQN";
import { CurrentNamespace } from "alchemy/Namespace";
import * as Effect from "effect/Effect";

/**
 * The Worker declared as `id` in the current namespace. `Worker.ref` takes its
 * id from the root of the stack.
 */
export const siblingWorker = (id: string) =>
  Effect.flatMap(CurrentNamespace, (namespace) => Worker.ref(toFqn(namespace, id)));
