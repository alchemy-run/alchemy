import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:breachedpassworddetection", "live"];

const settings = auth0.getBreachedPasswordDetection({});

test.provider(
  "change breached password detection, update it, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      const first = yield* stack.deploy(
        Auth0.BreachedPasswordDetection("Breached", {
          enabled: true,
          shields: ["block", "admin_notification"],
          adminNotificationFrequency: ["daily"],
          stage: { pre_user_registration: { shields: ["block"] } },
        }),
      );
      expect(first.enabled).toBe(true);
      expect(first.captured).toEqual({
        enabled: before.enabled,
        shields: before.shields,
        admin_notification_frequency: before.admin_notification_frequency,
        stage: { pre_user_registration: before.stage?.pre_user_registration },
      });

      const changed = yield* settings;
      expect(changed.enabled).toBe(true);
      expect([...(changed.shields ?? [])].sort()).toEqual(["admin_notification", "block"]);
      expect(changed.admin_notification_frequency).toEqual(["daily"]);
      expect(changed.stage?.pre_user_registration?.shields).toEqual(["block"]);
      expect(changed.stage?.pre_change_password).toEqual(before.stage?.pre_change_password);

      // Update in place; the notification frequency leaves the props and
      // is written back.
      yield* stack.deploy(
        Auth0.BreachedPasswordDetection("Breached", {
          enabled: true,
          shields: ["block"],
          stage: {
            pre_user_registration: { shields: ["block"] },
            pre_change_password: { shields: ["block"] },
          },
        }),
      );
      const updated = yield* settings;
      expect(updated.shields).toEqual(["block"]);
      expect(updated.admin_notification_frequency).toEqual(before.admin_notification_frequency);
      expect(updated.stage?.pre_change_password?.shields).toEqual(["block"]);

      // Destroy writes the captured values back.
      yield* stack.destroy();
      expect(yield* settings).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
