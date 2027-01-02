import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:selfserviceprofile", "live"];

const waitUntilGone = (profileId: string) =>
  auth0.getSelfServiceProfile({ id: profileId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("SelfServiceProfileNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create a self-service profile, update it, clear what it no longer sets, list it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Auth0.SelfServiceProfile("CustomerSso", {
          description: "First",
          allowedStrategies: ["samlp", "oidc"],
          userAttributes: [{ name: "email", description: "Work email", isOptional: false }],
          branding: { colors: { primary: "#112233" } },
        }),
      );
      const { profileId } = first;
      expect(profileId.startsWith("ssp_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.name)).toBe(true);
      expect([...first.allowedStrategies].sort()).toEqual(["oidc", "samlp"]);

      const fetched = yield* auth0.getSelfServiceProfile({ id: profileId });
      expect(fetched.name).toEqual(first.name);
      expect(fetched.description).toEqual("First");
      expect([...(fetched.allowed_strategies ?? [])].sort()).toEqual(["oidc", "samlp"]);
      expect(fetched.user_attributes).toEqual([
        { name: "email", description: "Work email", is_optional: false },
      ]);
      expect(fetched.branding?.colors?.primary).toEqual("#112233");

      // Update in place: new description, attributes and branding.
      const second = yield* stack.deploy(
        Auth0.SelfServiceProfile("CustomerSso", {
          description: "Second",
          allowedStrategies: ["okta"],
          userAttributes: [
            { name: "email", description: "Work email", isOptional: false },
            { name: "department", description: "Department", isOptional: true },
          ],
          branding: { logoUrl: "https://example.com/logo.png", colors: { primary: "#445566" } },
        }),
      );
      expect(second.profileId).toEqual(profileId);
      const refetched = yield* auth0.getSelfServiceProfile({ id: profileId });
      expect(refetched.description).toEqual("Second");
      expect(refetched.allowed_strategies).toEqual(["okta"]);
      expect(refetched.user_attributes?.map((a) => a.name)).toEqual(["email", "department"]);
      expect(refetched.branding).toEqual({
        logo_url: "https://example.com/logo.png",
        colors: { primary: "#445566" },
      });

      // Props left out that an earlier deploy set are cleared.
      yield* stack.deploy(Auth0.SelfServiceProfile("CustomerSso", {}));
      const cleared = yield* auth0.getSelfServiceProfile({ id: profileId });
      expect(cleared.description ?? "").toEqual("");
      expect(cleared.branding ?? undefined).toBeUndefined();
      expect(cleared.user_attributes ?? []).toEqual([]);
      expect((cleared.allowed_strategies ?? []).length).toBeGreaterThan(5);

      const provider = yield* Provider.findProvider(Auth0.SelfServiceProfile);
      const listed = yield* provider.list();
      expect(listed.some((profile) => profile.profileId === profileId)).toBe(true);
      expect(listed.every((profile) => Auth0.hasPhysicalNameShape(profile.name))).toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilGone(profileId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
