import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as apiKeys from "@distilled.cloud/daytona-v2/api_keys";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const findKey = (projectId: string, keyId: string) =>
  DaytonaV2.withControlPlaneAuth("DaytonaV2.ProjectApiKey.test")(
    apiKeys.listProjectApiKeys.items({ project_id: projectId }).pipe(
      Stream.filter((k) => k.id === keyId && !k.revoked_at),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

// Control-plane resources need a user session; a project API key can't manage
// them (the provider fails with UserSessionRequired). Set DAYTONA_JWT_TOKEN and
// DAYTONA_PROJECT_ID to run this.
test.provider.skipIf(!process.env.DAYTONA_JWT_TOKEN)(
  "mint a scoped v2 ProjectApiKey with syncToV0: false, preserve on redeploy, revoke on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        DaytonaV2.ProjectApiKey("ScopedKey", {
          permissions: ["read:sandboxes"],
          syncToV0: false,
        }),
      );
      expect(created.syncToV0).toBe(false);
      expect(Redacted.value(created.token).length).toBeGreaterThan(0);

      const observed = yield* findKey(created.projectId, created.keyId);
      expect(observed?.id).toBe(created.keyId);
      expect(observed?.sync_to_v0).toBe(false);

      const again = yield* stack.deploy(
        DaytonaV2.ProjectApiKey("ScopedKey", {
          permissions: ["read:sandboxes"],
          syncToV0: false,
        }),
      );
      expect(again.keyId).toBe(created.keyId);

      yield* stack.destroy();
      expect(yield* findKey(created.projectId, created.keyId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
