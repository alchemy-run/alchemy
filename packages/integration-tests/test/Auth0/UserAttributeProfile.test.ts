import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as profiles from "@distilled.cloud/auth0/unstable/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:userattributeprofile", "live"];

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
  oob(profiles.getUserAttributeProfile({ id: profileId })).pipe(
    Effect.as("found" as const),
    Effect.catchTag("UserAttributeProfileNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const DEFAULT_SAML = [
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier",
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn",
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
];

test.provider(
  "create a user attribute profile, update it, reset what it no longer sets, list it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Auth0.UserAttributeProfile("Workforce", {
          userId: {
            scimMapping: "userName",
            strategyOverrides: {
              waad: { oidcMapping: "oid" },
              google_apps: { oidcMapping: "email" },
            },
          },
          userAttributes: {
            email: {
              description: "Work email",
              label: "Email",
              auth0Mapping: "email",
              profileRequired: true,
              oidcMapping: { mapping: "${context.tokenset.email}", displayName: "email" },
              scimMapping: "emails[primary eq true].value",
            },
            name: { description: "Full name", label: "Name", auth0Mapping: "name" },
          },
        }),
      );
      const { profileId } = first;
      expect(profileId.startsWith("uap_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.name, 128)).toBe(true);
      expect([...first.userAttributeNames].sort()).toEqual(["email", "name"]);

      const fetched = yield* oob(profiles.getUserAttributeProfile({ id: profileId }));
      expect(fetched.name).toEqual(first.name);
      expect(fetched.user_id).toEqual({
        oidc_mapping: "sub",
        saml_mapping: DEFAULT_SAML,
        scim_mapping: "userName",
        strategy_overrides: {
          waad: { oidc_mapping: "oid" },
          google_apps: { oidc_mapping: "email" },
        },
      });
      expect(fetched.user_attributes?.email).toEqual({
        description: "Work email",
        label: "Email",
        auth0_mapping: "email",
        profile_required: true,
        oidc_mapping: { mapping: "${context.tokenset.email}", display_name: "email" },
        scim_mapping: "emails[primary eq true].value",
      });

      // Update in place: an attribute dropped, one changed, one strategy dropped.
      const second = yield* stack.deploy(
        Auth0.UserAttributeProfile("Workforce", {
          userId: { scimMapping: "userName", strategyOverrides: { waad: { oidcMapping: "oid" } } },
          userAttributes: {
            email: {
              description: "Email address",
              label: "Email",
              auth0Mapping: "email",
              samlMapping: ["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"],
            },
          },
        }),
      );
      expect(second.profileId).toEqual(profileId);
      expect(second.userAttributeNames).toEqual(["email"]);
      const updated = yield* oob(profiles.getUserAttributeProfile({ id: profileId }));
      expect(Object.keys(updated.user_attributes ?? {})).toEqual(["email"]);
      expect(updated.user_attributes?.email).toEqual({
        description: "Email address",
        label: "Email",
        auth0_mapping: "email",
        profile_required: false,
        saml_mapping: ["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"],
      });
      expect(updated.user_id?.strategy_overrides).toEqual({ waad: { oidc_mapping: "oid" } });

      // A user ID mapping left out goes back to Auth0's default.
      yield* stack.deploy(
        Auth0.UserAttributeProfile("Workforce", {
          userAttributes: {
            email: { description: "Email address", label: "Email", auth0Mapping: "email" },
          },
        }),
      );
      const reset = yield* oob(profiles.getUserAttributeProfile({ id: profileId }));
      expect(reset.user_id?.scim_mapping).toEqual("externalId");
      expect(reset.user_id?.saml_mapping).toEqual(DEFAULT_SAML);
      expect(reset.user_id?.strategy_overrides ?? {}).toEqual({});
      expect(reset.user_attributes?.email?.saml_mapping).toBeUndefined();

      const provider = yield* Provider.findProvider(Auth0.UserAttributeProfile);
      const listed = yield* provider.list();
      expect(listed.some((profile) => profile.profileId === profileId)).toBe(true);
      expect(listed.every((profile) => Auth0.hasPhysicalNameShape(profile.name, 128))).toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilGone(profileId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
