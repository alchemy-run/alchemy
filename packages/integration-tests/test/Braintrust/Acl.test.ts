import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Acls from "@distilled.cloud/braintrust/acls";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create and delete a Braintrust Acl",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("acl-proj", stack.stage);
      const groupName = testName("acl-group", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          const group = yield* Braintrust.Group("Grp", { name: groupName });
          return yield* Braintrust.Acl("ProjReadAcl", {
            object_type: "project",
            object_id: project.id,
            group_id: group.id,
            permission: "read",
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* Acls.getAclByAclId({ acl_id: created.id });
      expect(fetched.id).toBe(created.id);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:acl", "live"],
    timeout: 90_000,
  },
);
