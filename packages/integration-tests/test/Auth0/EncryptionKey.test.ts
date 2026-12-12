import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:encryptionkey", "live"];

/**
 * A customer-provided root key rewrites the tenant's key hierarchy, so the
 * lifecycle never runs by default. Set `AUTH0_TEST_BYOK=1` on a tenant you
 * can afford to break (with the Highly Regulated Identity add-on), plus
 * `AUTH0_TEST_BYOK_WRAPPED_KEY` (a 256-bit AES key wrapped with the
 * `publicWrappingKey` printed by the first step, base64) to also import
 * material.
 */
const byok = !!process.env.AUTH0_TEST_BYOK;

const tenantKeys = auth0.getEncryptionKeys.items({ per_page: 50 }).pipe(
  Stream.runCollect,
  Effect.map((keys) => Array.from(keys) as auth0.EncryptionKey[]),
);

test.provider(
  "never list the tenant's own keys, and plan a key without creating it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // Read only: the tenant has its own keys, and list never returns them.
      const keys = yield* tenantKeys;
      expect(keys.length).toBeGreaterThan(0);
      const provider = yield* Provider.findProvider(Auth0.EncryptionKey);
      expect(yield* provider.list()).toEqual([]);

      // A plan reads nothing it would write, and creates nothing.
      const plan = yield* stack.plan(Auth0.EncryptionKey("RootKey", {}));
      expect(plan.resources.RootKey?.action).toEqual("create");
      expect((yield* tenantKeys).map((key) => key.kid).sort()).toEqual(
        keys.map((key) => key.kid).sort(),
      );
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(!byok)(
  "create a customer-provided root key, import its material, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(Auth0.EncryptionKey("RootKey", {}));
      expect(created.type).toEqual("customer-provided-root-key");
      expect(created.state).toEqual("pre-activation");
      expect(created.publicWrappingKey).toContain("BEGIN PUBLIC KEY");
      const fetched = yield* auth0.getEncryptionKey({ kid: created.kid });
      expect(fetched.state).toEqual("pre-activation");

      const wrapped = Option.getOrUndefined(
        yield* Config.option(Config.String("AUTH0_TEST_BYOK_WRAPPED_KEY")),
      );
      if (wrapped !== undefined) {
        const active = yield* stack.deploy(
          Auth0.EncryptionKey("RootKey", { wrappedKey: Redacted.make(wrapped) }),
        );
        expect(active.kid).toEqual(created.kid);
        expect(active.state).toEqual("active");
      }

      yield* stack.destroy();
      const gone = yield* auth0.getEncryptionKey({ kid: created.kid }).pipe(
        Effect.map((key) => key.state),
        Effect.catchTag("EncryptionKeyNotFound", () => Effect.succeed("gone" as const)),
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (state) => state === "gone" || state === "destroyed",
          times: 10,
        }),
      );
      expect(["gone", "destroyed"]).toContain(gone);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
