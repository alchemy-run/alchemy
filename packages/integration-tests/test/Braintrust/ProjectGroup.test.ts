import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as ProjectGroups from "@distilled.cloud/braintrust/project_groups";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

const ENTERPRISE = process.env.BRAINTRUST_TEST_ENTERPRISE === "1";

test.provider.skipIf(ENTERPRISE)(
  "ProjectGroup create returns typed PaymentRequired on non-Enterprise plan",
  (stack) =>
    Effect.gen(function* () {
      const err = yield* ProjectGroups.createProjectGroup({
        name: testName("proj-group-probe", stack.stage),
      }).pipe(Effect.flip);
      expect(err._tag).toBe("PaymentRequired");
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:project-group", "live"],
    timeout: 60_000,
  },
);

test.provider.skipIf(!ENTERPRISE)(
  "create, update, and delete a Braintrust ProjectGroup",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const groupName = testName("proj-group", stack.stage);

      const created = yield* stack.deploy(
        Braintrust.ProjectGroup("Group", {
          name: groupName,
          description: "Initial group",
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* ProjectGroups.getProjectGroupByProjectGroupId({
        project_group_id: created.id,
      });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Braintrust.ProjectGroup("Group", {
          name: groupName,
          description: "Updated group",
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated group");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:project-group", "live"],
    timeout: 90_000,
  },
);

test.provider.skipIf(!ENTERPRISE)(
  "moving a project updates both group memberships",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (move: boolean) =>
        stack.deploy(
          Effect.gen(function* () {
            const a = yield* Braintrust.ProjectGroup("A", {
              name: testName("group-a", stack.stage),
            });
            const b = yield* Braintrust.ProjectGroup("B", {
              name: testName("group-b", stack.stage),
            });
            const project = yield* Braintrust.Project("Moving", {
              name: testName("group-member", stack.stage),
              project_group_name: move ? b.name : a.name,
            });
            return { a: a.id, b: b.id, id: project.id };
          }),
        );
      const members = (project_group_id: string) =>
        ProjectGroups.getProjectGroupByProjectGroupId({ project_group_id }).pipe(
          Effect.map((group) => group.member_projects),
        );
      const before = yield* deploy(false);
      expect(yield* members(before.a)).toContain(before.id);
      const after = yield* deploy(true);
      expect(after.id).toBe(before.id);
      expect(yield* members(before.a)).not.toContain(after.id);
      expect(yield* members(before.b)).toContain(after.id);
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)), logLevel),
  { tags: ["provider:braintrust", "provider:braintrust:project-group", "live"], timeout: 90000 },
);
