import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.WORKOS_TEST)(
  "LogoutUri",
  { tags: ["provider:workos", "live"] },
  () => {
    test.provider(
      "creates, replaces on uri change, looks up and deletes a logout URI",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const uri = `https://example.com/alchemy-test/${stack.stage}/`;
          const provider = yield* Provider.findProvider(WorkOS.LogoutUri);

          const created = yield* stack.deploy(WorkOS.LogoutUri("PostLogout", { uri }));
          expect(created.uri).toBe(uri);

          const found = yield* provider.lookup!({ uri });
          expect(found?.id).toBe(created.id);

          const nextUri = `${uri}v2/`;
          const replaced = yield* stack.deploy(WorkOS.LogoutUri("PostLogout", { uri: nextUri }));
          expect(replaced.id).not.toBe(created.id);
          expect(yield* provider.lookup!({ uri })).toBeUndefined();

          yield* stack.destroy();

          expect(yield* provider.lookup!({ uri: nextUri })).toBeUndefined();
        }).pipe(logLevel),
      { tags: ["provider:workos", "provider:workos:logout-uri", "live"], timeout: 120_000 },
    );
  },
);
