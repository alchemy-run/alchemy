import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Actions from "@distilled.cloud/github/actions";
import * as Dependabot from "@distilled.cloud/github/dependabot";
import * as Repos from "@distilled.cloud/github/repos";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Stream from "effect/Stream";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Dependabot organization secrets need an organization the token administers (the
// `admin:org` scope) — the dedicated test org, never a real one. Set
// GITHUB_TEST_OWNER="" to skip.
const organization = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repository = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";

// Secret names are unique per organization, so derive them from the stage to
// keep concurrent users and worktrees apart. GitHub upper-cases names and
// allows only `[A-Z0-9_]`.
const secretName = (stage: string, suffix: string) =>
  `ALCHEMY_ORG_DEPENDABOT_${stage}_${suffix}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_");

const observeSecret = (name: string) =>
  gh(Dependabot.getOrgSecret({ org: organization, secret_name: name })).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const observeSelectedRepositoryIds = (name: string) =>
  gh(
    Stream.runCollect(
      Dependabot.listSelectedReposForOrgSecret.items({
        org: organization,
        secret_name: name,
        per_page: 100,
      }),
    ),
  ).pipe(Effect.map((repos) => repos.map((repo) => repo.id)));

const actionsSecretExists = (name: string) =>
  gh(Actions.getOrgSecret({ org: organization, secret_name: name })).pipe(
    Effect.as(true),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

const testRepoId = gh(Repos.get({ owner: organization, repo: repository })).pipe(
  Effect.map((repo) => repo.id),
);

const deploySecret = (
  props: Pick<GitHub.OrganizationDependabotSecretProps, "name" | "visibility"> & {
    value: string;
    selectTestRepo?: boolean;
  },
) =>
  Effect.gen(function* () {
    // `Repository` defaults to `retain`: ensure the shared host repo exists
    // without ever deleting it on destroy.
    const repo = yield* GitHub.Repository("Repo", {
      owner: organization,
      name: repository,
      description: "alchemy-effect secret test host",
      visibility: "private",
      autoInit: true,
    });
    return yield* GitHub.OrganizationDependabotSecret("OrganizationDependabotSecret", {
      organization,
      name: props.name,
      value: Redacted.make(props.value),
      visibility: props.visibility,
      selectedRepositoryIds: props.selectTestRepo ? [repo.repoId] : undefined,
    });
  });

test.provider.skipIf(!organization)(
  "OrganizationDependabotSecret stores, updates and renames a Dependabot organization secret, and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const first = secretName(stack.stage, "A");
      const renamed = secretName(stack.stage, "B");
      yield* stack.destroy();

      // Create: shared with the test repository only.
      const created = yield* stack.deploy(
        deploySecret({
          name: first,
          value: "hunter2",
          visibility: "selected",
          selectTestRepo: true,
        }),
      );
      const repoId = yield* testRepoId;
      expect(created.visibility).toEqual("selected");
      const observedCreated = yield* observeSecret(first);
      expect(observedCreated?.visibility).toEqual("selected");
      expect(observedCreated?.updated_at).toEqual(created.updatedAt);
      expect(yield* observeSelectedRepositoryIds(first)).toEqual([repoId]);
      expect(yield* actionsSecretExists(first)).toBe(false);

      // GitHub reports `updated_at` to the second.
      yield* Effect.sleep("1100 millis");

      // Update: a new value and a wider visibility, in place.
      const updated = yield* stack.deploy(
        deploySecret({ name: first, value: "hunter3", visibility: "private" }),
      );
      expect(updated.visibility).toEqual("private");
      expect(updated.updatedAt).not.toEqual(created.updatedAt);
      const observedUpdated = yield* observeSecret(first);
      expect(observedUpdated?.visibility).toEqual("private");
      expect(observedUpdated?.updated_at).toEqual(updated.updatedAt);

      // Rename: replaces the secret and removes the old one.
      const replaced = yield* stack.deploy(
        deploySecret({
          name: renamed,
          value: "hunter3",
          visibility: "selected",
          selectTestRepo: true,
        }),
      );
      expect(replaced.visibility).toEqual("selected");
      expect((yield* observeSecret(renamed))?.visibility).toEqual("selected");
      expect(yield* observeSelectedRepositoryIds(renamed)).toEqual([repoId]);
      expect(yield* observeSecret(first)).toBeUndefined();

      yield* stack.destroy();

      expect(yield* observeSecret(renamed)).toBeUndefined();
    }).pipe(logLevel),
  {
    tags: [
      "provider:github",
      "provider:github:repository",
      "provider:github:organization-dependabot-secret",
      "live",
    ],
    timeout: 120_000,
  },
);
