import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as userProfiles from "@distilled.cloud/anthropic/user_profiles";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

const profileExists = (userProfileId: string) =>
  userProfiles.getUserProfile({ user_profile_id: userProfileId }).pipe(
    Effect.as(true),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

test.provider(
  "create, rename, change details and metadata, and delete a user profile",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const profile = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.UserProfile("Tenant", {
            name: "Acme Corp",
            externalUser: { referenceId: "tenant_42", entityType: "business", country: "US" },
            metadata: { plan: "enterprise", region: "us" },
          });
        }),
      );
      expect(profile.userProfileId).toMatch(/^uprof_/);
      expect(profile.name).toBe("Acme Corp");
      expect(profile.accessType).toBe("application");
      expect(profile.enforcementStatus).toBe("unrestricted");
      expect(profile.metadata).toEqual({ plan: "enterprise", region: "us" });
      const created = yield* userProfiles.getUserProfile({
        user_profile_id: profile.userProfileId,
      });
      expect(created.external_user_details.reference_id).toBe("tenant_42");
      expect(created.external_user_details.entity_type).toBe("business");
      expect(created.external_user_details.country).toBe("US");
      expect(created.metadata["alchemy::id"]).toBe("Tenant");

      // Unchanged props plan nothing.
      const unchanged = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Anthropic.UserProfile("Tenant", {
            name: "Acme Corp",
            externalUser: { referenceId: "tenant_42", entityType: "business", country: "US" },
            metadata: { plan: "enterprise", region: "us" },
          });
        }),
      );
      expect(unchanged.resources.Tenant?.action).toBe("noop");

      // A new name, country and metadata update the same profile in place;
      // a field left out of `externalUser` keeps its value.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.UserProfile("Tenant", {
            name: "Acme Corporation",
            externalUser: { country: "DE" },
            metadata: { plan: "team" },
          });
        }),
      );
      expect(updated.userProfileId).toBe(profile.userProfileId);
      expect(updated.name).toBe("Acme Corporation");
      const observed = yield* userProfiles.getUserProfile({
        user_profile_id: profile.userProfileId,
      });
      expect(observed.name).toBe("Acme Corporation");
      expect(observed.external_user_details.country).toBe("DE");
      expect(observed.external_user_details.reference_id).toBe("tenant_42");
      expect(observed.metadata.plan).toBe("team");
      // The API has no way to remove a metadata key: a dropped one is emptied.
      expect(observed.metadata.region ?? "").toBe("");
      expect(observed.metadata["alchemy::id"]).toBe("Tenant");

      yield* stack.destroy();
      expect(yield* profileExists(profile.userProfileId)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "looks a profile up by id",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const profile = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.UserProfile("Standing", { name: "Standing" });
        }),
      );
      const found = yield* stack.deploy(
        Effect.gen(function* () {
          const standing = yield* Anthropic.UserProfile("Standing", { name: "Standing" });
          const looked = Anthropic.UserProfile.lookup({ userProfileId: standing.userProfileId });
          return { id: looked.userProfileId, name: looked.name };
        }),
      );
      expect(found.id).toBe(profile.userProfileId);
      expect(found.name).toBe("Standing");

      yield* stack.destroy();
      expect(yield* profileExists(profile.userProfileId)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);
