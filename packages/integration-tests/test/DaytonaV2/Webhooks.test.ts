import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
// Webhook initialization is one-way in Daytona (delete is a no-op), so every run
// converges on the organization's single standing Svix application.
test.provider(
  "initialize organization webhooks and keep the same Svix application on redeploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const hooks = yield* stack.deploy(DaytonaV2.Webhooks("Hooks", {}));
      expect(hooks.initialized).toBe(true);
      expect(hooks.svixApplicationId).toBeTypeOf("string");
      const observed = yield* DaytonaV2.withControlPlaneAuth("DaytonaV2.Webhooks.test")(
        organizations.getOrganizationWebhooks({ org_id: hooks.orgId }),
      );
      expect(observed.initialized).toBe(true);
      expect(observed.svix_application_id).toBe(hooks.svixApplicationId);

      const again = yield* stack.deploy(DaytonaV2.Webhooks("Hooks", {}));
      expect(again.svixApplicationId).toBe(hooks.svixApplicationId);

      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
