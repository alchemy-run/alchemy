import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Actions from "@distilled.cloud/github/actions";
import * as Effect from "effect/Effect";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

// The settings belong to the shared host repository; every test here
// restores them out-of-band when it ends. Set GITHUB_TEST_OWNER="" to skip.
const owner = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repository = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";
const repo = { owner, repo: repository };

// The test org forbids write permissions for the GITHUB_TOKEN (and
// approving pull requests), an org-wide setting. Set this on an org that
// allows them to run the full workflow-permissions lifecycle.
const workflowWriteAllowed = !!process.env.GITHUB_TEST_WORKFLOW_WRITE;

// Both tests change the same repository's settings.
const exclusive = "github:test-repo-actions-permissions";

const tags = [
  "provider:github",
  "provider:github:repository",
  "provider:github:actions-permissions",
  "live",
];

const observe = gh(
  Effect.gen(function* () {
    const permissions = yield* Actions.getGithubActionsPermissionsRepository(repo);
    const selected =
      permissions.enabled && permissions.allowed_actions === "selected"
        ? yield* Actions.getAllowedActionsRepository(repo)
        : undefined;
    const workflow = yield* Actions.getGithubActionsDefaultWorkflowPermissionsRepository(repo);
    return { permissions, selected, workflow };
  }),
);

/** Put the repository's original settings back, whatever the test did. */
const restoreOriginals = Effect.gen(function* () {
  const original = yield* observe;
  yield* Effect.addFinalizer(() =>
    gh(
      Effect.gen(function* () {
        const { permissions, selected, workflow } = original;
        yield* Actions.setGithubActionsPermissionsRepository({
          ...repo,
          enabled: permissions.enabled,
          ...(permissions.enabled && permissions.allowed_actions !== undefined
            ? { allowed_actions: permissions.allowed_actions }
            : {}),
          ...(permissions.sha_pinning_required !== undefined
            ? { sha_pinning_required: permissions.sha_pinning_required }
            : {}),
        });
        if (selected !== undefined) {
          yield* Actions.setAllowedActionsRepository({ ...repo, ...selected });
        }
        yield* Actions.setGithubActionsDefaultWorkflowPermissionsRepository({
          ...repo,
          ...workflow,
        });
      }),
    ).pipe(Effect.ignore),
  );
});

const hostRepository = GitHub.Repository("Repo", {
  owner,
  name: repository,
  description: "alchemy-effect secret test host",
  visibility: "private",
  autoInit: true,
});

test.provider.skipIf(!owner)(
  "ActionsPermissions sets, updates and leaves a repository's Actions settings on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* restoreOriginals;
      yield* stack.destroy();

      // Create: restrict to selected actions, require SHA pinning.
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          yield* hostRepository;
          return yield* GitHub.ActionsPermissions("ActionsPermissions", {
            owner,
            repository,
            enabled: true,
            allowedActions: "selected",
            shaPinningRequired: true,
            selectedActions: {
              githubOwnedAllowed: true,
              verifiedAllowed: false,
              patternsAllowed: ["alchemy-run/*"],
            },
            defaultWorkflowPermissions: "read",
            canApprovePullRequestReviews: false,
          });
        }),
      );
      expect(created.allowedActions).toBe("selected");
      expect(created.shaPinningRequired).toBe(true);
      expect(created.selectedActions).toEqual({
        githubOwnedAllowed: true,
        verifiedAllowed: false,
        patternsAllowed: ["alchemy-run/*"],
      });
      expect(created.defaultWorkflowPermissions).toBe("read");

      const afterCreate = yield* observe;
      expect(afterCreate.permissions.enabled).toBe(true);
      expect(afterCreate.permissions.allowed_actions).toBe("selected");
      expect(afterCreate.permissions.sha_pinning_required).toBe(true);
      expect(afterCreate.selected).toEqual({
        github_owned_allowed: true,
        verified_allowed: false,
        patterns_allowed: ["alchemy-run/*"],
      });
      expect(afterCreate.workflow.default_workflow_permissions).toBe("read");

      // Update: only local actions, no SHA pinning. The omitted workflow
      // props are left alone.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          yield* hostRepository;
          return yield* GitHub.ActionsPermissions("ActionsPermissions", {
            owner,
            repository,
            allowedActions: "local_only",
            shaPinningRequired: false,
          });
        }),
      );
      expect(updated.allowedActions).toBe("local_only");
      expect(updated.selectedActions).toBeUndefined();
      const afterUpdate = yield* observe;
      expect(afterUpdate.permissions.allowed_actions).toBe("local_only");
      expect(afterUpdate.permissions.sha_pinning_required).toBe(false);
      expect(afterUpdate.workflow).toEqual(afterCreate.workflow);

      // selectedActions is refused unless allowedActions is "selected".
      const refused = yield* stack
        .deploy(
          Effect.gen(function* () {
            yield* hostRepository;
            return yield* GitHub.ActionsPermissions("ActionsPermissions", {
              owner,
              repository,
              allowedActions: "local_only",
              selectedActions: { githubOwnedAllowed: true },
            });
          }),
        )
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(GitHub.SelectedActionsNotAllowed);

      // Destroy leaves the settings as they are.
      yield* stack.destroy();
      const afterDestroy = yield* observe;
      expect(afterDestroy.permissions.allowed_actions).toBe("local_only");
      expect(afterDestroy.permissions.sha_pinning_required).toBe(false);
    }),
  { tags, timeout: 120_000, exclusive },
);

test.provider.skipIf(!owner || workflowWriteAllowed)(
  "ActionsPermissions fails with a typed error when the organization forbids write workflow permissions",
  (stack) =>
    Effect.gen(function* () {
      yield* restoreOriginals;
      yield* stack.destroy();

      const error = yield* stack
        .deploy(
          Effect.gen(function* () {
            yield* hostRepository;
            return yield* GitHub.ActionsPermissions("ActionsPermissions", {
              owner,
              repository,
              defaultWorkflowPermissions: "write",
            });
          }),
        )
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(Actions.WorkflowPermissionsRestrictedByOrganization);

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000, exclusive },
);

test.provider.skipIf(!owner || !workflowWriteAllowed)(
  "ActionsPermissions sets the GITHUB_TOKEN's default permissions",
  (stack) =>
    Effect.gen(function* () {
      yield* restoreOriginals;
      yield* stack.destroy();

      const deploy = (
        defaultWorkflowPermissions: "read" | "write",
        canApprovePullRequestReviews: boolean,
      ) =>
        stack.deploy(
          Effect.gen(function* () {
            yield* hostRepository;
            return yield* GitHub.ActionsPermissions("ActionsPermissions", {
              owner,
              repository,
              defaultWorkflowPermissions,
              canApprovePullRequestReviews,
            });
          }),
        );

      const written = yield* deploy("write", true);
      expect(written.defaultWorkflowPermissions).toBe("write");
      expect((yield* observe).workflow).toEqual({
        default_workflow_permissions: "write",
        can_approve_pull_request_reviews: true,
      });

      yield* deploy("read", false);
      expect((yield* observe).workflow).toEqual({
        default_workflow_permissions: "read",
        can_approve_pull_request_reviews: false,
      });

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000, exclusive },
);
