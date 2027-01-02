import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:phoneproviderprotection", "live"];

const settings = auth0.getPhoneProviderProtection({});

test.provider(
  "change phone provider protection, update it, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;
      // Set the other strategy than the tenant's, then switch back and forth.
      const other = before.type === "exponential" ? "default" : "exponential";

      const first = yield* stack.deploy(
        Auth0.PhoneProviderProtection("TollFraud", { type: other }),
      );
      expect(first.type).toEqual(other);
      expect(first.captured).toEqual({ type: before.type });
      expect((yield* settings).type).toEqual(other);

      // Update in place.
      const second = yield* stack.deploy(
        Auth0.PhoneProviderProtection("TollFraud", { type: before.type }),
      );
      expect(second.type).toEqual(before.type);
      expect((yield* settings).type).toEqual(before.type);

      yield* stack.deploy(Auth0.PhoneProviderProtection("TollFraud", { type: other }));
      expect((yield* settings).type).toEqual(other);

      // Destroy writes the captured value back.
      yield* stack.destroy();
      expect(yield* settings).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
