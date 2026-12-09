// The same as `stack.ts`, with a pure annotation on the stack and on each
// call in its arguments. With them rolldown leaves the stack out of the
// module's bundle.
import * as Convex from "@alchemy.run/convex";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export class Hello extends Convex.Query<Hello>()("annotated:hello", {
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

const AnnotatedLive = Layer.succeed(
  Hello,
  Effect.fn(function* () {
    return "hello";
  }),
);

export class AnnotatedModule extends Convex.Module<AnnotatedModule>()(
  "annotated",
  { main: import.meta.url, functions: [Hello] },
  AnnotatedLive,
) {}

export default /* @__PURE__ */ Alchemy.Stack(
  "ModuleAndAnnotatedStack",
  { providers: /* @__PURE__ */ Convex.providers(), state: /* @__PURE__ */ Alchemy.localState() },
  /* @__PURE__ */ Effect.gen(function* () {
    const functions = yield* Convex.Functions("Functions", {
      backend: { url: "http://127.0.0.1:3210", adminKey: Redacted.make("not-a-key") },
      modules: [AnnotatedModule],
    });
    return { url: functions.url };
  }),
);
