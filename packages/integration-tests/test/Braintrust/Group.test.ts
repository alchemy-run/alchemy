import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Groups from "@distilled.cloud/braintrust/groups";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust Group",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("group", stack.stage);

      const created = yield* stack.deploy(
        Braintrust.Group("Group", {
          name,
          description: "Initial group",
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* Groups.getGroupByGroupId({ group_id: created.id });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Braintrust.Group("Group", {
          name,
          description: "Updated group",
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated group");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:group", "live"],
    timeout: 90_000,
  },
);
