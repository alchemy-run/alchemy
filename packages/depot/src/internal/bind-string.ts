import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";

export const bindString = (value: string | Output<string, RuntimeContext>) =>
  typeof value === "string" ? Effect.succeed(Effect.succeed(value)) : value.asEffect();
