import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:suspiciousipthrottling", "live"];

const settings = auth0.getSuspiciousIpThrottling({});

test.provider(
  "change suspicious IP throttling, update it, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      const first = yield* stack.deploy(
        Auth0.SuspiciousIpThrottling("Throttling", {
          enabled: true,
          shields: ["block"],
          allowlist: ["203.0.113.0/24"],
          stage: { pre_login: { max_attempts: 42, rate: 1_728_000 } },
        }),
      );
      expect(first.stage?.pre_login?.max_attempts).toEqual(42);
      expect(first.captured).toEqual({
        enabled: before.enabled,
        shields: before.shields,
        allowlist: before.allowlist,
        stage: { pre_login: before.stage?.pre_login },
      });

      const changed = yield* settings;
      expect(changed.shields).toEqual(["block"]);
      expect(changed.allowlist).toEqual(["203.0.113.0/24"]);
      expect(changed.stage?.pre_login).toEqual({ max_attempts: 42, rate: 1_728_000 });
      // Stages the props leave out keep their limits.
      expect(changed.stage?.pre_user_registration).toEqual(before.stage?.pre_user_registration);

      // Update in place; the allowlist leaves the props and is written back.
      yield* stack.deploy(
        Auth0.SuspiciousIpThrottling("Throttling", {
          enabled: true,
          shields: ["block", "admin_notification"],
          stage: {
            pre_login: { max_attempts: 43, rate: 1_728_000 },
            pre_user_registration: { max_attempts: 21, rate: 2_400 },
          },
        }),
      );
      const updated = yield* settings;
      expect([...(updated.shields ?? [])].sort()).toEqual(["admin_notification", "block"]);
      expect(updated.allowlist).toEqual(before.allowlist);
      expect(updated.stage?.pre_login).toEqual({ max_attempts: 43, rate: 1_728_000 });
      expect(updated.stage?.pre_user_registration).toEqual({ max_attempts: 21, rate: 2_400 });

      // Destroy writes the captured values back.
      yield* stack.destroy();
      expect(yield* settings).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
