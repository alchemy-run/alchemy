import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:bruteforceprotection", "live"];

const settings = auth0.getBruteForceProtection({});

test.provider(
  "change brute-force protection, update it, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      const first = yield* stack.deploy(
        Auth0.BruteForceProtection("BruteForce", {
          enabled: true,
          shields: ["block"],
          allowlist: ["203.0.113.0/24"],
          mode: "count_per_identifier",
          maxAttempts: 7,
        }),
      );
      expect(first.maxAttempts).toEqual(7);
      expect(first.captured).toEqual({
        enabled: before.enabled,
        shields: before.shields,
        allowlist: before.allowlist,
        mode: before.mode,
        max_attempts: before.max_attempts,
      });

      const changed = yield* settings;
      expect(changed.enabled).toBe(true);
      expect(changed.shields).toEqual(["block"]);
      expect(changed.allowlist).toEqual(["203.0.113.0/24"]);
      expect(changed.mode).toEqual("count_per_identifier");
      expect(changed.max_attempts).toEqual(7);

      // Update in place; the allowlist leaves the props and is written back.
      const second = yield* stack.deploy(
        Auth0.BruteForceProtection("BruteForce", {
          enabled: true,
          shields: ["block", "user_notification"],
          mode: "count_per_identifier",
          maxAttempts: 8,
        }),
      );
      expect(second.maxAttempts).toEqual(8);
      expect(second.captured).not.toHaveProperty("allowlist");
      // The first capture is kept, not overwritten with this stack's values.
      expect(second.captured.max_attempts).toEqual(before.max_attempts);

      const updated = yield* settings;
      expect(updated.max_attempts).toEqual(8);
      expect([...(updated.shields ?? [])].sort()).toEqual(["block", "user_notification"]);
      expect(updated.allowlist).toEqual(before.allowlist);

      // Destroy writes the captured values back.
      yield* stack.destroy();
      expect(yield* settings).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
