import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:connectionprofile", "live"];

/** An out-of-band call that waits out the tenant-wide 429 other suites cause. */
const oob = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

const waitUntilGone = (profileId: string) =>
  oob(auth0.getConnectionProfile({ id: profileId })).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ConnectionProfileNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const ALL_SCOPES = ["get:users", "post:users", "patch:users", "delete:users", "put:users"];

test.provider(
  "create a connection profile, update it, reset what it no longer sets, list it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Auth0.ConnectionProfile("CustomerSso", {
          connectionNamePrefixTemplate: "sso-{org_id}-",
          enabledFeatures: ["scim"],
          organization: { showAsButton: "optional", assignMembershipOnLogin: "required" },
          provisioning: { scim: { tokens: { scopes: ["get:users", "post:users"] } } },
          strategyOverrides: { oidc: { enabledFeatures: ["scim", "universal_logout"] } },
        }),
      );
      const { profileId } = first;
      expect(profileId.startsWith("cop_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.name, 50)).toBe(true);
      expect(first.enabledFeatures).toEqual(["scim"]);

      const fetched = yield* oob(auth0.getConnectionProfile({ id: profileId }));
      expect(fetched.name).toEqual(first.name);
      expect(fetched.connection_name_prefix_template).toEqual("sso-{org_id}-");
      expect(fetched.organization).toEqual({
        show_as_button: "optional",
        assign_membership_on_login: "required",
      });
      expect(fetched.provisioning?.scim?.tokens.scopes).toEqual(["get:users", "post:users"]);
      expect(fetched.strategy_overrides).toEqual({
        oidc: { enabled_features: ["scim", "universal_logout"] },
      });

      // Update in place: other features and overrides, one strategy dropped.
      const second = yield* stack.deploy(
        Auth0.ConnectionProfile("CustomerSso", {
          connectionNamePrefixTemplate: "sso-{org_id}-",
          enabledFeatures: ["scim", "directory_sync"],
          organization: { showAsButton: "none", assignMembershipOnLogin: "optional" },
          provisioning: { scim: { tokens: { scopes: ["get:users", "post:users"] } } },
          strategyOverrides: { samlp: { enabledFeatures: ["universal_logout"] } },
        }),
      );
      expect(second.profileId).toEqual(profileId);
      const updated = yield* oob(auth0.getConnectionProfile({ id: profileId }));
      expect([...(updated.enabled_features ?? [])].sort()).toEqual(["directory_sync", "scim"]);
      expect(updated.organization?.assign_membership_on_login).toEqual("optional");
      expect(updated.strategy_overrides).toEqual({
        samlp: { enabled_features: ["universal_logout"] },
      });

      // Settings left out that an earlier deploy set go back to Auth0's defaults.
      yield* stack.deploy(Auth0.ConnectionProfile("CustomerSso", {}));
      const reset = yield* oob(auth0.getConnectionProfile({ id: profileId }));
      expect(reset.connection_name_prefix_template).toEqual("con-{org_id}-");
      expect([...(reset.enabled_features ?? [])].sort()).toEqual([
        "directory_sync",
        "scim",
        "universal_logout",
      ]);
      expect(reset.organization).toEqual({
        show_as_button: "none",
        assign_membership_on_login: "none",
      });
      expect(reset.provisioning?.scim?.tokens.scopes).toEqual(ALL_SCOPES);
      expect(reset.strategy_overrides ?? {}).toEqual({});

      const provider = yield* Provider.findProvider(Auth0.ConnectionProfile);
      const listed = yield* provider.list();
      expect(listed.some((profile) => profile.profileId === profileId)).toBe(true);
      expect(listed.every((profile) => Auth0.hasPhysicalNameShape(profile.name, 50))).toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilGone(profileId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
