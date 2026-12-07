import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as apiKeys from "@distilled.cloud/daytona/v2/api_keys";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const find = (orgId: string, keyId: string) =>
  DaytonaV2.withControlPlaneAuth("DaytonaV2.OrgApiKey.test")(
    apiKeys.getOrgApiKey({ org_id: orgId, key_id: keyId }).pipe(
      // Revoking keeps the record, with `revoked_at` set.
      Effect.map((k) => (k.revoked_at ? undefined : k)),
      Effect.catchTag("NotFound", () => Effect.undefined),
    ),
  );

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
test.provider(
  "mint an organization API key, keep it on redeploy, revoke it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const key = yield* stack.deploy(
        DaytonaV2.OrgApiKey("Reader", { permissions: ["read:audit"] }),
      );
      expect(Redacted.value(key.token)).not.toBe("");
      expect((yield* find(key.orgId, key.keyId))?.id).toBe(key.keyId);

      const again = yield* stack.deploy(
        DaytonaV2.OrgApiKey("Reader", { permissions: ["read:audit"] }),
      );
      expect(again.keyId).toBe(key.keyId);

      yield* stack.destroy();
      expect(yield* find(key.orgId, key.keyId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
