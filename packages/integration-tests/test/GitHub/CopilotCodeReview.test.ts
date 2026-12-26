import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Copilot from "@distilled.cloud/github/copilot";
import * as Effect from "effect/Effect";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

// The settings belong to the shared host repository; the test restores the
// values it found there. Set GITHUB_TEST_OWNER="" to skip.
const owner = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repository = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";

const getSettings = gh(Copilot.getRepositoryCodeReviewSettings({ owner, repo: repository }));

const deploySettings = (props: Omit<GitHub.CopilotCodeReviewProps, "owner" | "repository">) =>
  Effect.gen(function* () {
    // `Repository` defaults to `retain`: ensure the host repo exists without
    // ever deleting it on destroy.
    yield* GitHub.Repository("Repo", {
      owner,
      name: repository,
      description: "alchemy-effect secret test host",
      visibility: "private",
      autoInit: true,
    });
    return yield* GitHub.CopilotCodeReview("CopilotCodeReview", {
      owner,
      repository,
      ...props,
    });
  });

test.provider.skipIf(!owner)(
  "CopilotCodeReview applies only the set settings, updates them, and leaves them on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const original = yield* getSettings;
      // Put the repository back the way the test found it, even on failure.
      yield* Effect.addFinalizer(() =>
        gh(
          Copilot.updateRepositoryCodeReviewSettings({
            owner,
            repo: repository,
            review_effort: original.review_effort.configured ?? "inherit",
            severity_filter: original.severity_filter,
            custom_instructions_enabled: original.custom_instructions_enabled,
            mcp_enabled: original.mcp_enabled,
            cross_repo_context_enabled: original.cross_repo_context_enabled,
          }),
        ).pipe(Effect.ignore),
      );

      // Create: only the set props change; the others keep GitHub's values.
      const created = yield* stack.deploy(
        deploySettings({ reviewEffort: "max", severityFilter: "low", mcpEnabled: false }),
      );
      expect(created).toMatchObject({
        reviewEffort: "max",
        effectiveReviewEffort: "max",
        severityFilter: "low",
        mcpEnabled: false,
      });
      const afterCreate = yield* getSettings;
      expect(afterCreate.review_effort.configured).toBe("max");
      expect(afterCreate.severity_filter).toBe("low");
      expect(afterCreate.mcp_enabled).toBe(false);
      expect(afterCreate.custom_instructions_enabled).toBe(original.custom_instructions_enabled);
      expect(afterCreate.cross_repo_context_enabled).toBe(original.cross_repo_context_enabled);

      // Update: change every setting in place.
      const updated = yield* stack.deploy(
        deploySettings({
          reviewEffort: "lite",
          severityFilter: "low_and_medium",
          customInstructionsEnabled: false,
          mcpEnabled: true,
          crossRepoContextEnabled: false,
        }),
      );
      expect(updated).toMatchObject({
        reviewEffort: "lite",
        severityFilter: "low_and_medium",
        customInstructionsEnabled: false,
        mcpEnabled: true,
        crossRepoContextEnabled: false,
      });
      const afterUpdate = yield* getSettings;
      expect(afterUpdate.review_effort.configured).toBe("lite");
      expect(afterUpdate.severity_filter).toBe("low_and_medium");
      expect(afterUpdate.custom_instructions_enabled).toBe(false);
      expect(afterUpdate.mcp_enabled).toBe(true);
      expect(afterUpdate.cross_repo_context_enabled).toBe(false);

      // `inherit` clears the repository's review effort.
      const inherited = yield* stack.deploy(deploySettings({ reviewEffort: "inherit" }));
      expect(inherited.reviewEffort).toBeUndefined();
      expect((yield* getSettings).review_effort.configured).toBeNull();

      // Destroy leaves the settings as they are on GitHub.
      yield* stack.destroy();
      const afterDestroy = yield* getSettings;
      expect(afterDestroy.severity_filter).toBe("low_and_medium");
      expect(afterDestroy.custom_instructions_enabled).toBe(false);
    }),
  {
    tags: [
      "provider:github",
      "provider:github:repository",
      "provider:github:copilot-code-review",
      "live",
    ],
    timeout: 120_000,
  },
);
