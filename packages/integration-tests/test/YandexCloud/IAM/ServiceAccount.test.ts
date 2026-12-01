import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import { ServiceAccount } from "@alchemy.run/yandex-cloud/IAM";
import * as iam from "@distilled.cloud/yandex-cloud/iam_service_account";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: YandexCloud.providers() });

const tags = ["provider:yandex-cloud", "provider:yandex-cloud:iam", "live"];

const getAccount = (serviceAccountId: string) =>
  iam.getServiceAccount({ serviceAccountId }).pipe(
    Effect.map((account) => account as iam.ServiceAccount | undefined),
    Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
  );

test.provider(
  "create, update, and delete a service account",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const account = yield* stack.deploy(
        ServiceAccount("Worker", { description: "first", labels: { env: "test" } }),
      );

      const created = yield* getAccount(account.serviceAccountId);
      expect(created?.name).toBe(account.name);
      expect(created?.description).toBe("first");
      expect(created?.labels).toMatchObject({ env: "test", alchemy_id: "worker" });
      // Generated names fit Yandex's rules: lowercase, digits, hyphens.
      expect(account.name).toMatch(/^[a-z][-a-z0-9]{1,61}[a-z0-9]$/);

      const updated = yield* stack.deploy(
        ServiceAccount("Worker", { description: "second", labels: { env: "prod" } }),
      );
      // Description and labels update in place: same account.
      expect(updated.serviceAccountId).toBe(account.serviceAccountId);
      const observed = yield* getAccount(account.serviceAccountId);
      expect(observed?.description).toBe("second");
      expect(observed?.labels).toMatchObject({ env: "prod" });
      expect(observed?.labels?.env).toBe("prod");

      yield* stack.destroy();
      expect(yield* getAccount(account.serviceAccountId)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an update diffs labels against the observed ones, not the recorded ones",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deploy = (description: string) =>
        stack.deploy(ServiceAccount("Drifted", { description, labels: { team: "orders" } }));
      const account = yield* deploy("first");

      // Someone edits the labels in the console.
      const op = yield* iam.updateServiceAccount({
        serviceAccountId: account.serviceAccountId,
        updateMask: "labels",
        labels: { team: "payments", foreign: "yes" },
      });
      yield* YandexCloud.waitOperation(op);

      // A description-only change runs reconcile, which converges the labels too.
      yield* deploy("second");
      const observed = yield* getAccount(account.serviceAccountId);
      expect(observed?.description).toBe("second");
      expect(observed?.labels?.team).toBe("orders");
      expect(observed?.labels?.foreign).toBeUndefined();
      // Alchemy's ownership labels are restored too.
      expect(observed?.labels?.["alchemy_id"]).toBe("drifted");

      yield* stack.destroy();
      expect(yield* getAccount(account.serviceAccountId)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an explicit name is used as is, and a rename updates in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // Deterministic per user and stage, as Yandex names must be unique in the folder.
      const base = `alchemy-it-${stack.stage.toLowerCase().replace(/[^a-z0-9]/g, "-")}`.slice(
        0,
        50,
      );

      const account = yield* stack.deploy(ServiceAccount("Named", { name: `${base}-a` }));
      expect(account.name).toBe(`${base}-a`);

      const renamed = yield* stack.deploy(ServiceAccount("Named", { name: `${base}-b` }));
      expect(renamed.serviceAccountId).toBe(account.serviceAccountId);
      expect((yield* getAccount(account.serviceAccountId))?.name).toBe(`${base}-b`);

      yield* stack.destroy();
      expect(yield* getAccount(account.serviceAccountId)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);
