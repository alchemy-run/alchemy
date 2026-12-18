import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Output from "@/Output.ts";
import { Stack } from "@/Stack.ts";
import { Bucket } from "../test.resources.ts";

// Pins https://github.com/alchemy-run/alchemy/issues/1220 and #784: the engine
// resolves Outputs and Configs in props, not Effects, so an Effect prop is a
// type error instead of reaching the provider unresolved. Compile-only.

export const props = Effect.gen(function* () {
  yield* Bucket("Plain", { name: "plain" });
  yield* Bucket("FromOutput", { name: Output.literal("from-output") });
  yield* Bucket("FromConfig", { name: Config.String("BUCKET_NAME") });
  // A stage-dependent optional field stays lazy through Output.fromEffect.
  yield* Bucket("FromStage", {
    name: Output.fromEffect(Stack.useSync((s) => (s.stage === "prod" ? "prod" : undefined))),
  });
  // @ts-expect-error yield the Effect first
  yield* Bucket("FromEffect", { name: Effect.succeed("from-effect") });
});
