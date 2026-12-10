import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Actions from "@distilled.cloud/github/actions";
import * as Repos from "@distilled.cloud/github/repos";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Stream from "effect/Stream";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Organization variables need an organization the token administers (the
// `admin:org` scope) — the dedicated test org, never a real one. Set
// GITHUB_TEST_OWNER="" to skip.
const organization = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repository = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";

// Variable names are unique per organization, so derive them from the stage
// to keep concurrent users and worktrees apart. GitHub upper-cases names and
// allows only `[A-Z0-9_]`.
const variableName = (stage: string, suffix: string) =>
  `ALCHEMY_ORG_VAR_${stage}_${suffix}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_");

const observeVariable = (name: string) =>
  gh(Actions.getOrgVariable({ org: organization, name })).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const observeSelectedRepositoryIds = (name: string) =>
  gh(
    Stream.runCollect(
      Actions.listSelectedReposForOrgVariable.items({ org: organization, name, per_page: 100 }),
    ),
  ).pipe(Effect.map((repos) => repos.map((repo) => repo.id)));

const testRepoId = gh(Repos.get({ owner: organization, repo: repository })).pipe(
  Effect.map((repo) => repo.id),
);

const deployVariable = (
  props: Pick<GitHub.OrganizationVariableProps, "name" | "value" | "visibility"> & {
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
    return yield* GitHub.OrganizationVariable("OrganizationVariable", {
      organization,
      name: props.name,
      value: props.value,
      visibility: props.visibility,
      selectedRepositoryIds: props.selectTestRepo ? [repo.repoId] : undefined,
    });
  });

test.provider.skipIf(!organization)(
  "OrganizationVariable creates, updates and renames an organization variable, and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const first = variableName(stack.stage, "A");
      const renamed = variableName(stack.stage, "B");

      yield* stack.destroy();

      // Create: shared with the test repository only.
      const created = yield* stack.deploy(
        deployVariable({ name: first, value: "one", visibility: "selected", selectTestRepo: true }),
      );
      const repoId = yield* testRepoId;
      expect(created.value).toEqual("one");
      expect(created.visibility).toEqual("selected");
      const observedCreated = yield* observeVariable(first);
      expect(observedCreated?.value).toEqual("one");
      expect(observedCreated?.visibility).toEqual("selected");
      expect(yield* observeSelectedRepositoryIds(first)).toEqual([repoId]);

      // Redeploy unchanged: nothing to update.
      const plan = yield* stack.plan(
        deployVariable({ name: first, value: "one", visibility: "selected", selectTestRepo: true }),
      );
      expect(plan.resources.OrganizationVariable?.action).toEqual("noop");

      // Update: a new value and a wider visibility, in place.
      const updated = yield* stack.deploy(
        deployVariable({ name: first, value: "two", visibility: "private" }),
      );
      expect(updated.value).toEqual("two");
      expect(updated.visibility).toEqual("private");
      const observedUpdated = yield* observeVariable(first);
      expect(observedUpdated?.value).toEqual("two");
      expect(observedUpdated?.visibility).toEqual("private");

      // Rename: replaces the variable and removes the old one.
      const replaced = yield* stack.deploy(
        deployVariable({
          name: renamed,
          value: "two",
          visibility: "selected",
          selectTestRepo: true,
        }),
      );
      expect(replaced.visibility).toEqual("selected");
      expect((yield* observeVariable(renamed))?.value).toEqual("two");
      expect(yield* observeSelectedRepositoryIds(renamed)).toEqual([repoId]);
      expect(yield* observeVariable(first)).toBeUndefined();

      yield* stack.destroy();

      expect(yield* observeVariable(renamed)).toBeUndefined();
    }).pipe(logLevel),
  {
    tags: [
      "provider:github",
      "provider:github:repository",
      "provider:github:organization-variable",
      "live",
    ],
    timeout: 120_000,
  },
);
