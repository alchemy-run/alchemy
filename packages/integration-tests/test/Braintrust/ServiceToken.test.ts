import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { logLevel, test, testName } from "./helpers.ts";

const SERVICE_ACCOUNT_ID = process.env.BRAINTRUST_TEST_SERVICE_ACCOUNT_ID;

test.provider.skipIf(!SERVICE_ACCOUNT_ID)(
  "create and delete a Braintrust ServiceToken",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("svc-token", stack.stage);

      const created = yield* stack.deploy(
        Braintrust.ServiceToken("Token", {
          name,
          service_account_id: SERVICE_ACCOUNT_ID!,
        }),
      );
      expect(created.id).toBeTruthy();
      expect(Redacted.value(created.key)).toBeTruthy();

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:service-token", "live"],
    timeout: 90_000,
  },
);
