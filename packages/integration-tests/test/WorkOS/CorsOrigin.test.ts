import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.WORKOS_TEST)(
  "CorsOrigin",
  { tags: ["provider:workos", "live"] },
  () => {
    test.provider(
      "creates, replaces on origin change, looks up and deletes a CORS origin",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const origin = `https://example.com/alchemy-test/${stack.stage}`;
          const provider = yield* Provider.findProvider(WorkOS.CorsOrigin);

          const created = yield* stack.deploy(WorkOS.CorsOrigin("App", { origin }));
          expect(created.origin).toBe(origin);

          const found = yield* provider.lookup!({ origin });
          expect(found?.id).toBe(created.id);

          const nextOrigin = `${origin}-v2`;
          const replaced = yield* stack.deploy(WorkOS.CorsOrigin("App", { origin: nextOrigin }));
          expect(replaced.id).not.toBe(created.id);
          expect(yield* provider.lookup!({ origin })).toBeUndefined();

          yield* stack.destroy();

          expect(yield* provider.lookup!({ origin: nextOrigin })).toBeUndefined();
        }).pipe(logLevel),
      { tags: ["provider:workos", "provider:workos:cors-origin", "live"], timeout: 120_000 },
    );
  },
);
