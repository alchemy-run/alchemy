// One file with a module and the stack that deploys it.
import * as Convex from "@alchemy.run/convex";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export class Hello extends Convex.Query<Hello>()("stacked:hello", {
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

const StackedLive = Layer.succeed(
  Hello,
  Effect.fn(function* () {
    return "hello";
  }),
);

export class StackedModule extends Convex.Module<StackedModule>()(
  "stacked",
  { main: import.meta.url, functions: [Hello] },
  StackedLive,
) {}

export default Alchemy.Stack(
  "ModuleAndStack",
  { providers: Convex.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const functions = yield* Convex.Functions("Functions", {
      backend: { url: "http://127.0.0.1:3210", adminKey: Redacted.make("not-a-key") },
      modules: [StackedModule],
    });
    return { url: functions.url };
  }),
);
