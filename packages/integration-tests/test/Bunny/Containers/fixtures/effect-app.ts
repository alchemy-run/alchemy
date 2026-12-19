import * as Bunny from "@alchemy.run/bunny";
import * as Output from "alchemy/Output";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import { Images, repository } from "./images.ts";

/** The environment variable `runtime.set("Fixture.Secret", …)` writes. */
const BOUND_KEY = "Fixture_Secret";

const props = (handler: string, greeting: string) =>
  Effect.gen(function* () {
    const repo = yield* repository("effect-app");
    return {
      main: import.meta.url,
      handler,
      registry: Images,
      push: { repository: repo },
      env: { GREETING: greeting },
    };
  });

/**
 * Answers with its version, the `GREETING` variable, and a secret bound the
 * way a binding binds one: `set` on the runtime context at deploy, `get` in
 * the running container.
 */
const program = (version: string) =>
  Effect.gen(function* () {
    const runtime = yield* CurrentRuntimeContext;
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      yield* runtime!.set("Fixture.Secret", Output.literal(Redacted.make(`bound-${version}`)));
    }
    return {
      fetch: Effect.gen(function* () {
        const greeting = yield* Config.String("GREETING");
        const bound = yield* runtime!.get<Redacted.Redacted<string>>(BOUND_KEY);
        return yield* HttpServerResponse.json({
          runtime: "effect",
          version,
          greeting,
          boundIsRedacted: Redacted.isRedacted(bound),
          bound: bound === undefined ? undefined : Redacted.value(bound),
        });
      }).pipe(Effect.orDie),
    };
  });

/** The first build of the application. */
export class EffectAppV1 extends Bunny.Containers.Application<EffectAppV1>()(
  "EffectApp",
  props("EffectAppV1", "hello"),
  program("one"),
) {}

/** The same application with changed code and a changed environment. */
export class EffectAppV2 extends Bunny.Containers.Application<EffectAppV2>()(
  "EffectApp",
  props("EffectAppV2", "goodbye"),
  program("two"),
) {}
