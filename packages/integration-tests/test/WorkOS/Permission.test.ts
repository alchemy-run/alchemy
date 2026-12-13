import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.WORKOS_TEST)(
  "Permission",
  { tags: ["provider:workos", "live"] },
  () => {
    test.provider(
      "creates, updates, looks up and deletes a permission",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const slug = `alchemy-test-${stack.stage}-read`;
          const provider = yield* Provider.findProvider(WorkOS.Permission);

          const created = yield* stack.deploy(
            WorkOS.Permission("Read", {
              slug,
              name: "Alchemy test read",
              description: "first",
            }),
          );
          expect(created.slug).toBe(slug);
          expect(created.system).toBe(false);

          const found = yield* provider.lookup!({ slug });
          expect(found?.id).toBe(created.id);

          const updated = yield* stack.deploy(
            WorkOS.Permission("Read", {
              slug,
              name: "Alchemy test read v2",
              description: "second",
            }),
          );
          expect(updated.id).toBe(created.id);
          expect(updated.name).toBe("Alchemy test read v2");
          expect(updated.description).toBe("second");

          yield* stack.destroy();

          const gone = yield* provider.lookup!({ slug });
          expect(gone).toBeUndefined();
        }).pipe(logLevel),
      { tags: ["provider:workos", "provider:workos:permission", "live"], timeout: 120_000 },
    );
  },
);
