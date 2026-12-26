import { Project } from "@alchemy.run/neon/Project";
import * as Output from "alchemy/Output";
import { CurrentRuntimeContext, RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export const project = Project("AlchemyEnvProject", { region: "aws-us-east-2" });

export class BoundValue extends Context.Service<
  BoundValue,
  { readonly value: Effect.Effect<string | undefined, never, RuntimeContext> }
>()("BoundValue") {}

/** Registers `key` on the host through `RuntimeContext.set`, as cross-provider bindings do. */
export const boundValue = (key: string) =>
  Layer.effect(
    BoundValue,
    Effect.gen(function* () {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const runtime = yield* CurrentRuntimeContext;
        if (!runtime)
          return yield* Effect.die(
            new Error("BoundValue must be bound while initializing a Function"),
          );
        yield* runtime.set(key, Output.literal("bound"));
      }
      return {
        value: RuntimeContext.pipe(Effect.flatMap((runtime) => runtime.get<string>(key))),
      };
    }),
  );
