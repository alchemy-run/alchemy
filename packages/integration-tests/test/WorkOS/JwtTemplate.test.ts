import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as workos from "@distilled.cloud/workos/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// The JWT template is an environment singleton with no delete operation:
// this suite overwrites whatever the target environment holds. It only
// runs in a dedicated test environment (WORKOS_TEST_JWT_TEMPLATE=1) and
// restores the prior template afterwards when there was one.
describe.skipIf(!process.env.WORKOS_TEST || !process.env.WORKOS_TEST_JWT_TEMPLATE)(
  "JwtTemplate",
  { tags: ["provider:workos", "live"] },
  () => {
    test.provider(
      "sets and updates the JWT template, and refuses destroy",
      (stack) =>
        Effect.gen(function* () {
          const provider = yield* Provider.findProvider(WorkOS.JwtTemplate);
          const prior = yield* provider.list().pipe(Effect.map((all) => all[0]));

          yield* Effect.acquireUseRelease(
            Effect.void,
            () =>
              Effect.gen(function* () {
                const content = JSON.stringify({
                  alchemy_test_stage: stack.stage,
                });
                const created = yield* stack.deploy(WorkOS.JwtTemplate("Claims", { content }));
                expect(created.content).toBe(content);

                const next = JSON.stringify({
                  alchemy_test_stage: `${stack.stage}-v2`,
                });
                const updated = yield* stack.deploy(
                  WorkOS.JwtTemplate("Claims", { content: next }),
                );
                expect(updated.content).toBe(next);

                const error = yield* stack.destroy().pipe(Effect.flip);
                expect(error._tag).toBe("WorkOS.Conflict");
              }),
            () =>
              prior
                ? workos
                    .UpdateJwtTemplatesControllerJwtTemplate({ content: prior.content })
                    .pipe(Effect.ignore)
                : Effect.void,
          );
        }).pipe(logLevel),
      { tags: ["provider:workos", "provider:workos:jwt-template", "live"], timeout: 120_000 },
    );
  },
);
