import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Orgs from "@distilled.cloud/github/orgs";
import * as Teams from "@distilled.cloud/github/teams";
import * as Users from "@distilled.cloud/github/users";
import * as Effect from "effect/Effect";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

// The dedicated test org (never a real one). Set GITHUB_TEST_OWNER="" to skip.
const organization = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";

const getMembership = (teamSlug: string, username: string) =>
  gh(Teams.getMembershipForUserInOrg({ org: organization, team_slug: teamSlug, username })).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const deployMembership = (
  stage: string,
  username: string,
  role: "member" | "maintainer",
  suffix = "membership",
) =>
  Effect.gen(function* () {
    const team = yield* GitHub.Team("Team", {
      organization,
      name: `alchemy-${stage}-${suffix}`,
      privacy: "closed",
    });
    const membership = yield* GitHub.TeamMembership("Membership", {
      organization,
      teamSlug: team.slug,
      username,
      role,
    });
    return { team, membership };
  });

test.provider.skipIf(!organization)(
  "TeamMembership adds the authenticated user as maintainer, changes the role, and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      // Only the authenticated user: it touches team membership, never the
      // organization membership.
      const { login } = yield* gh(Users.getAuthenticated({}));

      yield* stack.destroy();

      // GitHub already made the creator a maintainer; the resource converges
      // to the declared role either way.
      const created = yield* stack.deploy(deployMembership(stack.stage, login, "maintainer"));
      expect(created.membership).toEqual({ role: "maintainer", state: "active" });
      expect((yield* getMembership(created.team.slug, login))?.role).toBe("maintainer");

      // Role change updates in place. The test user owns the organization,
      // and GitHub always reports an owner as a maintainer of its teams, so
      // the observed role stays `maintainer` while the PUT succeeds.
      const updated = yield* stack.deploy(deployMembership(stack.stage, login, "member"));
      expect(updated.team.teamId).toBe(created.team.teamId);
      const owner =
        (yield* gh(Orgs.getMembershipForUser({ org: organization, username: login }))).role ===
        "admin";
      const expectedRole = owner ? "maintainer" : "member";
      expect(updated.membership.role).toBe(expectedRole);
      expect((yield* getMembership(updated.team.slug, login))?.role).toBe(expectedRole);

      // Renaming the team changes its slug: the membership updates in place
      // and the user stays on the (same) team.
      const renamed = yield* stack.deploy(
        deployMembership(stack.stage, login, "member", "membership-renamed"),
      );
      expect(renamed.team.teamId).toBe(created.team.teamId);
      expect(renamed.team.slug).not.toBe(updated.team.slug);
      expect((yield* getMembership(renamed.team.slug, login))?.role).toBe(expectedRole);

      // Dropping the membership from the stack removes the user from the team.
      yield* stack.deploy(
        GitHub.Team("Team", {
          organization,
          name: `alchemy-${stack.stage}-membership-renamed`,
          privacy: "closed",
        }),
      );
      expect(yield* getMembership(renamed.team.slug, login)).toBeUndefined();

      yield* stack.destroy();

      // The team is deleted, and the membership with it.
      expect(yield* getMembership(renamed.team.slug, login)).toBeUndefined();
      expect(
        yield* gh(Teams.getByName({ org: organization, team_slug: renamed.team.slug })).pipe(
          Effect.as(true),
          Effect.catchTag("NotFound", () => Effect.succeed(false)),
        ),
      ).toBe(false);
    }),
  {
    tags: ["provider:github", "provider:github:team", "provider:github:team-membership", "live"],
    timeout: 120_000,
  },
);
