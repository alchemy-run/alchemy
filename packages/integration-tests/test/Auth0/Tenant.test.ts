import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Drift from "alchemy/Drift";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:tenant", "live"];

/**
 * The settings the test changes, as Auth0 holds them. A tenant that never set
 * a lifetime leaves it out and uses the default, which is what restoring it
 * writes.
 */
const settingsOf = auth0.tenantSettingsRoute({}).pipe(
  Effect.map((settings) => ({
    friendly_name: settings.friendly_name,
    picture_url: settings.picture_url,
    support_email: settings.support_email,
    support_url: settings.support_url,
    session_lifetime: settings.session_lifetime ?? 168,
    idle_session_lifetime: settings.idle_session_lifetime ?? 72,
  })),
);

test.provider(
  "set tenant settings, update them, and restore the captured values on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settingsOf;

      const first = yield* stack.deploy(
        Auth0.Tenant("Tenant", {
          friendlyName: "Alchemy Test Tenant",
          pictureUrl: "https://alchemy.run/alchemy-logo-dark.svg",
          supportEmail: "support@alchemy.run",
          supportUrl: "https://alchemy.run/support",
          sessionLifetime: 100,
          idleSessionLifetime: 50,
        }),
      );
      expect(first.friendlyName).toEqual("Alchemy Test Tenant");
      expect(first.sessionLifetime).toEqual(100);
      expect(first.captured.friendly_name).toEqual(before.friendly_name ?? null);
      expect(yield* settingsOf).toEqual({
        friendly_name: "Alchemy Test Tenant",
        picture_url: "https://alchemy.run/alchemy-logo-dark.svg",
        support_email: "support@alchemy.run",
        support_url: "https://alchemy.run/support",
        session_lifetime: 100,
        idle_session_lifetime: 50,
      });

      // Update in place; settings dropped from the props are written back now.
      const second = yield* stack.deploy(
        Auth0.Tenant("Tenant", {
          friendlyName: "Alchemy Test Tenant 2",
          supportEmail: "help@alchemy.run",
          sessionLifetime: 120,
        }),
      );
      expect(second.friendlyName).toEqual("Alchemy Test Tenant 2");
      expect(second.supportUrl).toBeUndefined();
      expect(Object.keys(second.captured).sort()).toEqual([
        "friendly_name",
        "session_lifetime",
        "support_email",
      ]);
      expect(yield* settingsOf).toEqual({
        ...before,
        friendly_name: "Alchemy Test Tenant 2",
        support_email: "help@alchemy.run",
        session_lifetime: 120,
      });

      // Singletons are never listed, so nuke never resets the tenant.
      const provider = yield* Provider.findProvider(Auth0.Tenant);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* settingsOf).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider(
  "a flag the props don't set is not drift",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const flagsOf = auth0
        .tenantSettingsRoute({})
        .pipe(Effect.map((settings) => (settings.flags ?? {}) as Record<string, unknown>));
      const before = yield* flagsOf;

      yield* stack.deploy(
        Auth0.Tenant("Tenant", { flags: { disable_clickjack_protection_headers: true } }),
      );
      expect((yield* flagsOf).disable_clickjack_protection_headers).toBe(true);

      // Someone changes a flag this stack doesn't manage.
      yield* auth0.patchSettings({
        flags: { enable_public_signup_user_exists_error: true },
      } as auth0.PatchSettingsRequest);
      const drift = yield* Drift.detect({ name: stack.name, stage: stack.stage }).pipe(
        Effect.provide(stack.state),
        Effect.ensuring(
          Effect.ignore(
            auth0.patchSettings({
              flags: {
                enable_public_signup_user_exists_error:
                  before.enable_public_signup_user_exists_error === true,
              },
            } as auth0.PatchSettingsRequest),
          ),
        ),
      );
      expect(Object.values(drift.resources).map((resource) => resource.action)).toEqual([
        "unchanged",
      ]);

      yield* stack.destroy();
      expect((yield* flagsOf).disable_clickjack_protection_headers).toEqual(
        before.disable_clickjack_protection_headers,
      );
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
