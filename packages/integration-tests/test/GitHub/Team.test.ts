import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Repos from "@distilled.cloud/github/repos";
import * as Teams from "@distilled.cloud/github/teams";
import { destroy } from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

// The dedicated test org (never a real one). Set GITHUB_TEST_OWNER="" to skip.
const organization = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repository = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";

// Team names are unique per organization: derive them from the stage so
// concurrent users and worktrees never share a team.
const teamName = (stage: string, suffix: string) => `alchemy-${stage}-${suffix}`;

const getTeam = (slug: string) =>
  gh(Teams.getByName({ org: organization, team_slug: slug })).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const repoTeamPermission = (slug: string) =>
  gh(Stream.runCollect(Repos.listTeams.items({ owner: organization, repo: repository }))).pipe(
    Effect.map((teams) => teams.find((team) => team.slug === slug)?.permission),
  );

test.provider.skipIf(!organization)(
  "Team creates, updates, renames in place, nests a child team, grants access, and is deleted on destroy",
  (stack) =>
    Effect.gen(function* () {
      const name = teamName(stack.stage, "team");
      const renamed = teamName(stack.stage, "team-renamed");
      const childName = teamName(stack.stage, "team-child");

      yield* stack.destroy();

      // Create
      const created = yield* stack.deploy(
        GitHub.Team("Team", {
          organization,
          name,
          description: "first",
          privacy: "secret",
        }),
      );
      expect(created.name).toBe(name);
      expect(created.privacy).toBe("secret");
      const observedCreated = yield* getTeam(created.slug);
      expect(observedCreated?.id).toBe(created.teamId);
      expect(observedCreated?.description).toBe("first");
      expect(observedCreated?.privacy).toBe("secret");

      // Update description and privacy in place
      const updated = yield* stack.deploy(
        GitHub.Team("Team", {
          organization,
          name,
          description: "second",
          privacy: "closed",
        }),
      );
      expect(updated.teamId).toBe(created.teamId);
      const observedUpdated = yield* getTeam(updated.slug);
      expect(observedUpdated?.description).toBe("second");
      expect(observedUpdated?.privacy).toBe("closed");

      // Rename in place: same id, new slug (GitHub redirects the old slug)
      const renamedTeam = yield* stack.deploy(
        GitHub.Team("Team", {
          organization,
          name: renamed,
          description: "second",
          privacy: "closed",
        }),
      );
      expect(renamedTeam.teamId).toBe(created.teamId);
      expect(renamedTeam.slug).not.toBe(created.slug);
      const observedRenamed = yield* getTeam(renamedTeam.slug);
      expect(observedRenamed?.id).toBe(created.teamId);
      expect(observedRenamed?.name).toBe(renamed);

      // Nest a child team and grant the parent access to the shared repo
      const { parent, child } = yield* stack.deploy(
        Effect.gen(function* () {
          // `Repository` defaults to `retain`: ensure the shared host repo
          // exists without ever deleting it on destroy.
          yield* GitHub.Repository("Repo", {
            owner: organization,
            name: repository,
            description: "alchemy-effect secret test host",
            visibility: "private",
            autoInit: true,
          });
          const parent = yield* GitHub.Team("Team", {
            organization,
            name: renamed,
            description: "second",
            privacy: "closed",
          });
          const child = yield* GitHub.Team("Child", {
            organization,
            name: childName,
            privacy: "closed",
            parentTeamId: parent.teamId,
          });
          yield* GitHub.TeamAccess("Access", {
            owner: organization,
            repository,
            teamSlug: parent.slug,
            permission: "pull",
          }).pipe(destroy());
          return { parent, child };
        }),
      );
      expect(child.parentTeamId).toBe(parent.teamId);
      expect((yield* getTeam(child.slug))?.parent?.id).toBe(parent.teamId);
      expect(yield* repoTeamPermission(parent.slug)).toBe("pull");

      yield* stack.destroy();

      expect(yield* getTeam(parent.slug)).toBeUndefined();
      expect(yield* getTeam(child.slug)).toBeUndefined();
      expect(yield* repoTeamPermission(parent.slug)).toBeUndefined();
    }),
  {
    tags: [
      "provider:github",
      "provider:github:team",
      "provider:github:teamaccess",
      "provider:github:repository",
      "live",
    ],
    timeout: 120_000,
  },
);
