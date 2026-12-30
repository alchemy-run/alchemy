import * as Fly from "@alchemy.run/fly";
import { bootstrap } from "@alchemy.run/fly/Bootstrap";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

// What the bundler defines in every deployed runtime.
globalThis.__ALCHEMY_RUNTIME__ = true;

class Keys extends Context.Service<Keys, { readonly refreshes: Effect.Effect<number> }>()("Keys") {}

/** Refreshes in the background for as long as its Layer lives. */
const KeysLive = Layer.effect(
  Keys,
  Effect.gen(function* () {
    const refreshes = yield* Ref.make(0);
    yield* Effect.addFinalizer(() => Effect.sync(() => console.log("keys released")));
    yield* Ref.update(refreshes, (n) => n + 1).pipe(
      Effect.andThen(Effect.sleep("50 millis")),
      Effect.forever,
      Effect.forkScoped,
    );
    return { refreshes: Ref.get(refreshes) };
  }),
);

const program = Effect.gen(function* () {
  const keys = yield* Keys;
  return {
    fetch: keys.refreshes.pipe(Effect.map((n) => HttpServerResponse.text(String(n)))),
  };
});

class Api extends Fly.Service<Api, {}>()("Api") {}

const props = { main: import.meta.url };

await bootstrap(
  process.env.PROVIDE_TO === "program"
    ? Api.make(props, program.pipe(Effect.provide(KeysLive)))
    : Api.make(props, program).pipe(Layer.provide(KeysLive)),
);
