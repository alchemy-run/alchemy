import type { Stored } from "@alchemy.run/ai/Middleware";
import type { AnyModel } from "@alchemy.run/ai/Model";
import type { prepareRemote } from "@alchemy.run/ai/Process";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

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
