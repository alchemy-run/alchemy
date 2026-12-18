import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { StandingWorkspace } from "./fixtures/standing.ts";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "provider:anthropic:workspace", "live"];

/**
 * A member of the organization who is not an admin: an admin reaches every
 * workspace already and cannot be given a membership. The same user on
 * every run, the one with the lowest id.
 */
const someMember = organizations.listUsers.items({}).pipe(
  Stream.filter((user) => user.role !== "admin"),
  Stream.runCollect,
  Effect.map((users) => Array.from(users).sort((a, b) => a.id.localeCompare(b.id))[0]),
  Anthropic.asAdmin,
);

const memberRole = (workspaceId: string, userId: string) =>
  organizations.getWorkspaceMember({ workspace_id: workspaceId, user_id: userId }).pipe(
    Effect.map((member): string | undefined => member.workspace_role),
    Effect.catchTag("NotFound", () => Effect.undefined),
    Anthropic.asAdmin,
  );

test.provider(
  "add a member to a workspace, change their role, and remove them",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const user = yield* someMember;
      expect(user.id).toMatch(/^user_/);

      const program = (role: Anthropic.WorkspaceRole) =>
        Effect.gen(function* () {
          const workspace = yield* StandingWorkspace;
          const member = yield* Anthropic.WorkspaceMember("Member", {
            workspace: workspace.workspaceId,
            user: user.id,
            role,
          });
          return { workspaceId: workspace.workspaceId, member };
        });

      const added = yield* stack.deploy(program("workspace_developer"));
      expect(added.member.userId).toBe(user.id);
      expect(added.member.workspaceId).toBe(added.workspaceId);
      expect(added.member.role).toBe("workspace_developer");
      expect(yield* memberRole(added.workspaceId, user.id)).toBe("workspace_developer");

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(program("workspace_developer"));
      expect(plan.resources.Member?.action).toBe("noop");

      // A new role updates the membership in place.
      const raised = yield* stack.deploy(program("workspace_admin"));
      expect(raised.member.role).toBe("workspace_admin");
      expect(yield* memberRole(added.workspaceId, user.id)).toBe("workspace_admin");

      // A member removed outside the stack is not an error on destroy.
      yield* organizations
        .deleteWorkspaceMember({ workspace_id: added.workspaceId, user_id: user.id })
        .pipe(Anthropic.asAdmin);
      yield* stack.destroy();
      expect(yield* memberRole(added.workspaceId, user.id)).toBeUndefined();
    }),
  { tags, timeout: 120_000, exclusive: "anthropic:standing-workspace" },
);
