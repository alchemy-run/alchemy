import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Orgs from "@distilled.cloud/github/orgs";
import * as Users from "@distilled.cloud/github/users";
import { destroy } from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

// The dedicated test org (never a real one).
const organization = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";

// A SECOND account's login. Never the authenticated user: removing them from
// the organization could lock them out of it. Without it the suite skips.
const member = process.env.GITHUB_TEST_ORG_MEMBER;

const getMembership = (username: string) =>
  gh(Orgs.getMembershipForUser({ org: organization, username })).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const deployMembership = (username: string, role: "admin" | "member") =>
  GitHub.OrganizationMembership("Member", { organization, username, role }).pipe(destroy());

test.provider.skipIf(!organization || !member)(
  "OrganizationMembership invites a member, changes the role, and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const username = member!;
      const { login } = yield* gh(Users.getAuthenticated({}));
      if (username.toLowerCase() === login.toLowerCase()) {
        return yield* Effect.die("GITHUB_TEST_ORG_MEMBER must not be the authenticated user");
      }

      yield* stack.destroy();

      // Invite: a user outside the org gets a pending invitation.
      const created = yield* stack.deploy(deployMembership(username, "member"));
      expect(created.role).toBe("member");
      expect((yield* getMembership(username))?.role).toBe("member");

      // Role change updates in place (the invitation's role while pending).
      const updated = yield* stack.deploy(deployMembership(username, "admin"));
      expect(updated.role).toBe("admin");
      expect((yield* getMembership(username))?.role).toBe("admin");

      yield* stack.destroy();

      // Removed from the org, or the pending invitation cancelled.
      expect(yield* getMembership(username)).toBeUndefined();
    }),
  {
    tags: ["provider:github", "provider:github:organization-membership", "live"],
    timeout: 120_000,
  },
);
