import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as aclsApi from "@distilled.cloud/braintrust/acls";
import * as groupsApi from "@distilled.cloud/braintrust/groups";
import * as projectGroupsApi from "@distilled.cloud/braintrust/project_groups";
import * as projectsApi from "@distilled.cloud/braintrust/projects";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { testName } from "../names.ts";
import { eventually, expectFound } from "./lookup.ts";

const { test } = Test.make({ providers: Braintrust.providers() });

const tags = ["provider:braintrust", "provider:braintrust:project-group", "live"];

const getProjectGroup = (projectGroupId: string) =>
  projectGroupsApi.getProjectGroupByProjectGroupId({ project_group_id: projectGroupId });

const OWNER_ROLE_ID = "7c1a37d9-00ac-4e61-b19a-499f4f4b30df";

/**
 * The owners group Braintrust makes with every project group: it holds the
 * Owner role on the project group, and deleting the project group leaves it
 * behind unless the provider deletes it.
 */
const ownersGroupOf = (projectGroupId: string) =>
  Effect.gen(function* () {
    const ownerGroupIds = (acls: ReadonlyArray<aclsApi.Acl>) =>
      acls.flatMap((acl) => (acl.role_id === OWNER_ROLE_ID && acl.group_id ? [acl.group_id] : []));
    const acls = yield* eventually(
      Stream.runCollect(
        aclsApi.aclListOrg.items({ object_type: "project_group", object_id: projectGroupId }),
      ),
      (acls) => expect(ownerGroupIds(acls)).toHaveLength(1),
    );
    const [groupId] = ownerGroupIds(acls);
    const group = yield* groupsApi.getGroupByGroupId({ group_id: groupId });
    expect(group.name).toMatch(/ owners( \(\d+\))?$/);
    expect(group.description).toMatch(/^Owners of the .+ project group$/);
    return groupId;
  });

const expectProjectGroupGone = (projectGroupId: string, ownersGroupId: string) =>
  Effect.gen(function* () {
    const exists = yield* getProjectGroup(projectGroupId).pipe(
      Effect.map(() => true),
      Effect.catchTag("ResourceInaccessible", () => Effect.succeed(false)),
      Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (found) => !found, times: 10 }),
    );
    expect(exists).toBe(false);
    yield* eventually(
      groupsApi.getGroupByGroupId({ group_id: ownersGroupId }).pipe(
        Effect.map((group) => !!group.deleted_at),
        Effect.catchTag("ResourceInaccessible", () => Effect.succeed(true)),
      ),
      (gone) => expect(gone).toBe(true),
    );
  });

const membersOf = (projectGroupId: string) =>
  getProjectGroup(projectGroupId).pipe(Effect.map((group) => group.member_projects));

test.provider(
  "create a project group, update and clear its description in place, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const group = yield* stack.deploy(
        Braintrust.ProjectGroup("ProjectGroup", { description: "first" }),
      );
      const created = yield* getProjectGroup(group.projectGroupId);
      expect(created.name).toBe(group.name);
      expect(created.org_id).toBe(group.orgId);
      expect(created.description).toBe("first");
      const owners = yield* ownersGroupOf(group.projectGroupId);
      yield* expectFound(Braintrust.ProjectGroup.lookup({ name: group.name }), group);

      const plan = yield* stack.plan(
        Braintrust.ProjectGroup("ProjectGroup", { description: "first" }),
      );
      expect(plan.resources.ProjectGroup.action).toBe("noop");

      const updated = yield* stack.deploy(
        Braintrust.ProjectGroup("ProjectGroup", { description: "second" }),
      );
      expect(updated.projectGroupId).toBe(group.projectGroupId);
      yield* eventually(getProjectGroup(group.projectGroupId), (observed) => {
        expect(observed.description).toBe("second");
      });

      const cleared = yield* stack.deploy(Braintrust.ProjectGroup("ProjectGroup", {}));
      expect(cleared.projectGroupId).toBe(group.projectGroupId);
      yield* eventually(getProjectGroup(group.projectGroupId), (observed) => {
        expect(observed.description || undefined).toBe(undefined);
      });

      yield* stack.destroy();
      yield* expectProjectGroupGone(group.projectGroupId, owners);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a project joins, moves between and leaves project groups through projectGroupIds",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Both groups stay deployed throughout; only the project's list changes.
      const program = (groups: ("A" | "B")[], description?: string) =>
        Effect.gen(function* () {
          const a = yield* Braintrust.ProjectGroup("A", {});
          const b = yield* Braintrust.ProjectGroup("B", {});
          const ids = { A: a.projectGroupId, B: b.projectGroupId };
          const project = yield* Braintrust.Project("Project", {
            description,
            projectGroupIds: groups.map((group) => ids[group]),
          });
          return { a: a.projectGroupId, b: b.projectGroupId, projectId: project.projectId };
        });

      const first = yield* stack.deploy(program(["A"], "kept"));
      const ownersA = yield* ownersGroupOf(first.a);
      const ownersB = yield* ownersGroupOf(first.b);
      expect(yield* membersOf(first.a)).toEqual([first.projectId]);
      expect(yield* membersOf(first.b)).toEqual([]);

      const both = yield* stack.deploy(program(["A", "B"], "kept"));
      expect(both.projectId).toBe(first.projectId);
      expect(yield* membersOf(first.a)).toEqual([first.projectId]);
      expect(yield* membersOf(first.b)).toEqual([first.projectId]);

      // Partial update: moving the project leaves its description alone.
      yield* stack.deploy(program(["B"], "kept"));
      expect(yield* membersOf(first.a)).toEqual([]);
      expect(yield* membersOf(first.b)).toEqual([first.projectId]);
      yield* eventually(
        projectsApi.getProjectByProjectId({ project_id: first.projectId }),
        (observed) => {
          expect(observed.description).toBe("kept");
        },
      );

      yield* stack.deploy(program([], "kept"));
      expect(yield* membersOf(first.a)).toEqual([]);
      expect(yield* membersOf(first.b)).toEqual([]);

      yield* stack.destroy();
      yield* expectProjectGroupGone(first.a, ownersA);
      yield* expectProjectGroupGone(first.b, ownersB);
    }),
  { tags },
);

test.provider(
  "a project without projectGroupIds keeps memberships made outside Alchemy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (description: string) =>
        Effect.gen(function* () {
          const group = yield* Braintrust.ProjectGroup("Group", {});
          const project = yield* Braintrust.Project("Project", { description });
          return { groupId: group.projectGroupId, projectId: project.projectId };
        });

      const { groupId, projectId } = yield* stack.deploy(program("first"));
      const owners = yield* ownersGroupOf(groupId);
      // Out of band, as someone would in the Braintrust UI.
      yield* projectGroupsApi.updateProjectGroup({
        project_group_id: groupId,
        add_member_projects: [projectId],
      });

      yield* stack.deploy(program("second"));
      expect(yield* membersOf(groupId)).toEqual([projectId]);

      yield* stack.destroy();
      yield* expectProjectGroupGone(groupId, owners);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "renaming an explicitly named project group keeps its id",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const group = yield* stack.deploy(
        Braintrust.ProjectGroup("ProjectGroup", { name: testName("alchemy-test-bt-pg-a") }),
      );
      const owners = yield* ownersGroupOf(group.projectGroupId);
      const renamed = yield* stack.deploy(
        Braintrust.ProjectGroup("ProjectGroup", { name: testName("alchemy-test-bt-pg-b") }),
      );
      expect(renamed.projectGroupId).toBe(group.projectGroupId);
      yield* eventually(getProjectGroup(group.projectGroupId), (observed) => {
        expect(observed.name).toBe(testName("alchemy-test-bt-pg-b"));
      });

      // Braintrust keeps the owners group's first name; delete still finds it.
      yield* stack.destroy();
      yield* expectProjectGroupGone(group.projectGroupId, owners);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a project group with an explicit name created elsewhere is refused unless adopted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("alchemy-test-bt-foreign-pg");
      const foreign = yield* projectGroupsApi.createProjectGroup({ name });
      const owners = yield* ownersGroupOf(foreign.id);

      const app = (allow: boolean) =>
        Braintrust.ProjectGroup("ProjectGroup", { name, description: "adopted" }).pipe(
          adopt(allow),
        );

      const refused = yield* stack.deploy(app(false)).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(app(true));
      expect(adopted.projectGroupId).toBe(foreign.id);
      yield* eventually(getProjectGroup(foreign.id), (observed) => {
        expect(observed.description).toBe("adopted");
      });

      yield* stack.destroy();
      yield* expectProjectGroupGone(foreign.id, owners);
    }),
  { tags, timeout: 120_000 },
);
