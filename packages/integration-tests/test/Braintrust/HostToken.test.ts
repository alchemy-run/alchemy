import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import { makeTest } from "./helpers.ts";

const test = makeTest();
test.provider(
  "bindings share one managed token per host and isolate different hosts",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const host = (id: string) =>
        Effect.gen(function* () {
          yield* Braintrust.BraintrustBindings.bindBraintrust;
          yield* Braintrust.BraintrustBindings.bindBraintrust;
        }).pipe(
          Effect.provide(
            Braintrust.runtimeCredentials({
              serviceAccountId: "00000000-0000-4000-8000-000000000001",
            }),
          ),
          Effect.provideService(Self, { Type: "Test", LogicalId: id }),
          Effect.provideService(RuntimeContext, {
            Type: "Test",
            id,
            env: {},
            set: (key) => Effect.succeed(key),
            get: () => Effect.undefined,
          }),
        );
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          yield* host("Writer");
          yield* host("Reader");
        }),
      );
      expect(Object.keys(plan.resources)).toHaveLength(2);
      for (const name of ["Writer", "Reader"])
        expect(
          Object.keys(plan.resources).some(
            (id) => id.includes(name) && id.includes("BraintrustHostToken"),
          ),
        ).toBe(true);

      // Two credential groups on one host each mint their own token.
      const grouped = yield* stack.plan(
        Effect.gen(function* () {
          const serviceAccountId = "00000000-0000-4000-8000-000000000001";
          yield* Braintrust.BraintrustBindings.bindBraintrust.pipe(
            Effect.provide(Braintrust.runtimeCredentials({ serviceAccountId })),
          );
          yield* Braintrust.BraintrustBindings.bindBraintrust.pipe(
            Effect.provide(
              Braintrust.runtimeCredentials({ serviceAccountId, apiKeyBinding: "PROMPT_READER" }),
            ),
          );
        }).pipe(
          Effect.provideService(Self, { Type: "Test", LogicalId: "Grouped" }),
          Effect.provideService(RuntimeContext, {
            Type: "Test",
            id: "Grouped",
            env: {},
            set: (key) => Effect.succeed(key),
            get: () => Effect.undefined,
          }),
        ),
      );
      const ids = Object.keys(grouped.resources);
      expect(ids).toHaveLength(2);
      expect(ids.some((id) => id.endsWith("BraintrustHostToken"))).toBe(true);
      expect(ids.some((id) => id.endsWith("BraintrustToken-PROMPT_READER"))).toBe(true);
      yield* stack.destroy();
    }),
  { tags: ["provider:braintrust", "live"], timeout: 30000 },
);
