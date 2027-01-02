import { Function } from "@alchemy.run/neon/Function";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { BoundValue, boundValue, project } from "./function-alchemy-env-binding.ts";

export default class AlchemyEnvFunction extends Function<AlchemyEnvFunction>()(
  "AlchemyEnvFunction",
  Effect.gen(function* () {
    return { project: yield* project, main: import.meta.url };
  }),
  Effect.gen(function* () {
    const bound = yield* BoundValue;
    return {
      fetch: Effect.gen(function* () {
        return HttpServerResponse.text((yield* bound.value) ?? "missing");
      }),
    };
  }).pipe(Effect.provide(boundValue("ALCHEMY_TEST_BINDING_VALUE"))),
) {}
