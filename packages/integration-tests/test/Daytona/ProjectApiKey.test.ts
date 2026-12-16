import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as apiKeys from "@distilled.cloud/daytona/v2/api_keys";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Daytona.providers() });

const findKey = (projectId: string, keyId: string) =>
  Daytona.withControlPlaneAuth("Daytona.ProjectApiKey.test")(
    apiKeys.listProjectApiKeys.items({ project_id: projectId }).pipe(
      Stream.filter((k) => k.id === keyId && !k.revoked_at),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

// Control-plane resources need a user session; a project API key can't manage
// them (the provider fails with UserSessionRequired). Sign the profile in with
// `alchemy profile edit --profile testing --add Daytona`.
test.provider(
  "mint a scoped ProjectApiKey with syncToV0: false, preserve on redeploy, revoke on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Daytona.ProjectApiKey("ScopedKey", {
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
        Daytona.ProjectApiKey("ScopedKey", {
          permissions: ["read:sandboxes"],
          syncToV0: false,
        }),
      );
      expect(again.keyId).toBe(created.keyId);

      yield* stack.destroy();
      expect(yield* findKey(created.projectId, created.keyId)).toBeUndefined();
    }),
  { tags: ["provider:daytona", "live"], timeout: 120_000 },
);
