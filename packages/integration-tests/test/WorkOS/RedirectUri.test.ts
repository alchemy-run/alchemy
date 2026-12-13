import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.WORKOS_TEST)(
  "RedirectUri",
  { tags: ["provider:workos", "live"] },
  () => {
    test.provider(
      "creates, replaces on uri change, looks up and deletes a redirect URI",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const uri = `https://example.com/alchemy-test/${stack.stage}/callback`;
          const provider = yield* Provider.findProvider(WorkOS.RedirectUri);

          const created = yield* stack.deploy(WorkOS.RedirectUri("Callback", { uri }));
          expect(created.uri).toBe(uri);

          const found = yield* provider.lookup!({ uri });
          expect(found?.id).toBe(created.id);

          // The update operation cannot change a URI, so a new URI is a
          // replacement: a new id, and the old URI is gone.
          const nextUri = `${uri}-v2`;
          const replaced = yield* stack.deploy(WorkOS.RedirectUri("Callback", { uri: nextUri }));
          expect(replaced.id).not.toBe(created.id);
          expect(yield* provider.lookup!({ uri })).toBeUndefined();
          expect((yield* provider.lookup!({ uri: nextUri }))?.id).toBe(replaced.id);

          yield* stack.destroy();

          expect(yield* provider.lookup!({ uri: nextUri })).toBeUndefined();
        }).pipe(logLevel),
      { tags: ["provider:workos", "provider:workos:redirect-uri", "live"], timeout: 120_000 },
    );
  },
);
