import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as modules from "@distilled.cloud/auth0/unstable/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:clientprofile", "live"];

/**
 * Auth0 hasn't enabled client profiles on every tenant: where it hasn't, the
 * Management API has no `client_profiles` scope to grant. Set
 * `AUTH0_TEST_CLIENT_PROFILES=1` on a tenant that has them.
 */
const withProfiles = process.env.AUTH0_TEST_CLIENT_PROFILES === "1";

test.provider.skipIf(withProfiles)(
  "a tenant without client profiles refuses one with Forbidden",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(Auth0.ClientProfile("CimdDefaults", { organizationUsage: "allow" }))
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "Forbidden" });
      yield* stack.destroy();
    }),
  { tags, timeout: 60_000, exclusive: "auth0:tenant" },
);

/** An out-of-band call, retried while other suites drain the tenant's rate limit. */
const distilled = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

test.provider.skipIf(!withProfiles)(
  "create a client profile, replace its settings, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Auth0.ClientProfile("CimdDefaults", {
          description: "Defaults for CIMD applications",
          organizationUsage: "allow",
          refreshToken: { tokenLifetime: 86400, idleTokenLifetime: 3600 },
        }),
      );
      expect(first.profileId).toMatch(/^cpr_/);
      expect(first).toMatchObject({
        description: "Defaults for CIMD applications",
        organizationUsage: "allow",
        refreshToken: { tokenLifetime: 86400, idleTokenLifetime: 3600 },
      });
      const created = yield* distilled(modules.getClientProfile({ id: first.profileId }));
      expect(created.name).toEqual(first.name);
      expect(created.apply_policy).toEqual({
        external_metadata_type: "cimd",
        external_metadata_created_by: "client",
      });
      expect(created.client_configuration).toEqual({
        organization_usage: { default_value: "allow" },
        refresh_token: {
          token_lifetime: { default_value: 86400 },
          idle_token_lifetime: { default_value: 3600 },
        },
      });

      // Other settings update in place; the ones the props drop are removed.
      const second = yield* stack.deploy(
        Auth0.ClientProfile("CimdDefaults", {
          requireProofOfPossession: true,
          oidcSupport: { isAllowed: true, allowedScopes: ["profile", "email"] },
        }),
      );
      expect(second.profileId).toEqual(first.profileId);
      expect(second.description).toBeUndefined();
      expect(second.organizationUsage).toBeUndefined();
      const updated = yield* distilled(modules.getClientProfile({ id: first.profileId }));
      expect(updated.description ?? undefined).toBeUndefined();
      expect(updated.client_configuration).toEqual({
        require_proof_of_possession: { default_value: true },
        oidc_support: { default_value: { is_allowed: true, allowed_scopes: ["profile", "email"] } },
      });

      // Redeploying unchanged keeps the profile as it is.
      const same = yield* stack.deploy(
        Auth0.ClientProfile("CimdDefaults", {
          requireProofOfPossession: true,
          oidcSupport: { isAllowed: true, allowedScopes: ["profile", "email"] },
        }),
      );
      expect(same).toEqual(second);

      // `list` finds the profile by its generated name.
      const provider = yield* Provider.findProvider(Auth0.ClientProfile);
      const listed = yield* provider.list();
      expect(listed.some((item) => item.profileId === first.profileId)).toBe(true);

      yield* stack.destroy();
      const gone = yield* distilled(
        modules.getClientProfile({ id: first.profileId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("ClientProfileNotFound", () => Effect.succeed("gone" as const)),
        ),
      );
      expect(gone).toEqual("gone");
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
