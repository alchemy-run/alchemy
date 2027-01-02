import { Function } from "@alchemy.run/neon/Function";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { BoundValue, boundValue } from "./function-alchemy-env-binding.ts";

export default class LocalAlchemyEnvFunction extends Function<LocalAlchemyEnvFunction>()(
  "LocalAlchemyEnvFunction",
  Effect.succeed({
    branch: { projectId: "local-project", branchId: "local-branch" },
    main: import.meta.url,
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
