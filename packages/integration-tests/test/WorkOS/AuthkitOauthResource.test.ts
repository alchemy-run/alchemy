import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.WORKOS_TEST)(
  "AuthkitOauthResource",
  { tags: ["provider:workos", "live"] },
  () => {
    test.provider(
      "creates, looks up and deletes an OAuth resource",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const uri = `https://example.com/alchemy-test/${stack.stage}/mcp`;
          const provider = yield* Provider.findProvider(WorkOS.AuthkitOauthResource);

          const created = yield* stack.deploy(WorkOS.AuthkitOauthResource("Mcp", { uri }));
          expect(created.uri).toBe(uri);
          expect(created.isDefault).toBe(false);

          const found = yield* provider.lookup!({ uri });
          expect(found?.id).toBe(created.id);

          yield* stack.destroy();

          expect(yield* provider.lookup!({ uri })).toBeUndefined();
        }).pipe(logLevel),
      {
        tags: ["provider:workos", "provider:workos:authkit-oauth-resource", "live"],
        timeout: 120_000,
      },
    );
  },
);
