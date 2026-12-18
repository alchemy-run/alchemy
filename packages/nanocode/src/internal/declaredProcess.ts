import type { Stored } from "@alchemy.run/ai/Middleware";
import type { AnyModel } from "@alchemy.run/ai/Model";
import type { prepareRemote } from "@alchemy.run/ai/Process";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import { Contracts } from "nanocode-ts";

// The SDK infers Responses from names such as gpt-5. Effect models always
// receive Messages, regardless of the user-facing name of the AI.Model.
const prefix = "claude-effect-";
export function wireModel(model: AnyModel, effect: boolean) {
  const name = model.modelName;
  return effect && (name.startsWith(prefix) || Contracts.wireProvider("claude", name) !== "claude")
    ? prefix + encodeURIComponent(name)
    : name;
}

export const Actor = Context.Reference<Stored | undefined>("Nanocode.Actor", {
  defaultValue: () => undefined,
});

export interface ProcessSettings {
  readonly name: string;
  readonly actorKeys: readonly string[];
  readonly externalSandbox?: boolean;
}

export interface DeclaredProcess extends ProcessSettings {
  readonly binding: string;
  readonly mcp: readonly string[];
  readonly models: readonly AnyModel[];
  readonly effectModels: boolean;
  readonly nativeWorkspace: boolean;
  readonly codeMode: boolean;
  readonly prepare: (
    context: Context.Context<never>,
  ) => Effect.Effect<Effect.Success<ReturnType<typeof prepareRemote>>>;
}
