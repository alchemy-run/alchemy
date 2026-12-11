import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Repos from "@distilled.cloud/github/repos";
import * as Output from "alchemy/Output";
import { destroy } from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const owner = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";

// Pages on a free-plan org needs a PUBLIC repository, so the site gets its
// own. The test token has no `delete_repo` scope, so the repository is
// retained (and re-converged on the next run) unless
// GITHUB_TEST_DELETE_REPO=1 opts into deleting it.
const canDeleteRepos = !!process.env.GITHUB_TEST_DELETE_REPO;

const repoName = (stage: string) =>
  `alchemy-pages-${stage}`.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 90);

const site = (name: string, props: Omit<GitHub.PagesProps, "owner" | "repository">) =>
  Effect.gen(function* () {
    const repoProps = { owner, name, visibility: "public", autoInit: true } as const;
    const repo = yield* canDeleteRepos
      ? GitHub.Repository("Repo", repoProps).pipe(destroy())
      : GitHub.Repository("Repo", repoProps);
    return yield* GitHub.Pages("Pages", {
      ...props,
      owner,
      repository: Output.map(repo.fullName, (fullName) => fullName.split("/")[1]!),
    });
  });

const getPages = (repo: string) =>
  gh(Repos.getPages({ owner, repo })).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

test.provider.skipIf(!owner)(
  "Pages publishes from a branch, switches to a workflow build, and unpublishes on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = repoName(stack.stage);

      // Create — legacy build from the default branch's root.
      const created = yield* stack.deploy(
        site(name, { buildType: "legacy", source: { branch: "main", path: "/" } }),
      );
      expect(created.buildType).toEqual("legacy");
      expect(created.source).toEqual({ branch: "main", path: "/" });
      const afterCreate = yield* getPages(name);
      expect(afterCreate?.build_type).toEqual("legacy");
      expect(afterCreate?.source).toEqual({ branch: "main", path: "/" });

      // Update — build with GitHub Actions instead.
      const updated = yield* stack.deploy(site(name, { buildType: "workflow" }));
      expect(updated.buildType).toEqual("workflow");
      const afterUpdate = yield* getPages(name);
      expect(afterUpdate?.build_type).toEqual("workflow");

      // Destroy — the site is unpublished.
      yield* stack.destroy();
      expect(yield* getPages(name)).toBeUndefined();
    }).pipe(logLevel),
  {
    tags: ["provider:github", "provider:github:pages", "live"],
    timeout: 120_000,
  },
);
