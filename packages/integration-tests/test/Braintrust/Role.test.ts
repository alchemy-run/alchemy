import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Roles from "@distilled.cloud/braintrust/roles";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust Role",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("role", stack.stage);

      const created = yield* stack.deploy(
        Braintrust.Role("Role", {
          name,
          description: "Initial role",
          member_permissions: [{ permission: "read", restrict_object_type: "dataset" }],
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* Roles.getRoleByRoleId({ role_id: created.id });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Braintrust.Role("Role", {
          name,
          description: "Updated role",
          member_permissions: [
            { permission: "read", restrict_object_type: "dataset" },
            { permission: "update", restrict_object_type: "dataset" },
          ],
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated role");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:role", "live"],
    timeout: 90_000,
  },
);
