import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Environments from "@distilled.cloud/braintrust/environments";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

const PAID = process.env.BRAINTRUST_TEST_PAID === "1";

test.provider.skipIf(PAID)(
  "Environment create returns typed PaymentRequired on Starter plan",
  (stack) =>
    Effect.gen(function* () {
      const err = yield* Environments.createEnvironment({
        name: "Staging Probe",
        slug: testName("env-probe", stack.stage),
      }).pipe(Effect.flip);
      expect(err._tag).toBe("PaymentRequired");
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:environment", "live"],
    timeout: 60_000,
  },
);

test.provider.skipIf(!PAID)(
  "create, update, and delete a Braintrust Environment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const slug = testName("env", stack.stage);

      const created = yield* stack.deploy(
        Braintrust.Environment("Env", {
          name: "Staging Test",
          slug,
          description: "Initial env",
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* Environments.getEnvironment({ environment_id: created.id });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Braintrust.Environment("Env", {
          name: "Staging Test",
          slug,
          description: "Updated env",
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated env");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:environment", "live"],
    timeout: 90_000,
  },
);
