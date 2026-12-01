import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import { Database } from "@alchemy.run/yandex-cloud/YDB";
import * as ydb from "@distilled.cloud/yandex-cloud/ydb_database";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: YandexCloud.providers() });

const tags = ["provider:yandex-cloud", "provider:yandex-cloud:ydb", "live"];

const getDatabase = (databaseId: string) =>
  ydb.getDatabase({ databaseId }).pipe(
    Effect.map((db) => db as ydb.Database | undefined),
    Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
  );

test.provider(
  "create, update, and delete a serverless database",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const db = yield* stack.deploy(Database("Orders", { labels: { env: "test" } }));
      const { folderId } = yield* YandexCloud.YandexCloudEnvironment.current;

      const created = yield* getDatabase(db.databaseId);
      expect(created?.folderId).toBe(folderId);
      expect(created?.status).toBe("RUNNING");
      expect(created?.serverlessDatabase).toBeDefined();
      expect(created?.labels).toMatchObject({ env: "test", alchemy_id: "orders" });
      expect(db.status).toBe("RUNNING");
      expect(db.documentApiEndpoint).toMatch(/^https:\/\/docapi\./);
      expect(db.databasePath).toMatch(/^\/ru-central1\//);
      expect(db.endpoint).toContain(db.databasePath);

      const updated = yield* stack.deploy(
        Database("Orders", {
          description: "orders",
          labels: { env: "prod" },
          serverless: { throttlingRcuLimit: 5, enableThrottlingRcuLimit: true },
        }),
      );
      expect(updated.databaseId).toBe(db.databaseId);
      const observed = yield* getDatabase(db.databaseId);
      expect(observed?.description).toBe("orders");
      expect(observed?.labels?.env).toBe("prod");
      expect(observed?.serverlessDatabase?.throttlingRcuLimit).toBe("5");
      expect(observed?.serverlessDatabase?.enableThrottlingRcuLimit).toBe(true);

      yield* stack.destroy();
      expect(yield* getDatabase(db.databaseId)).toBeUndefined();
    }),
  { tags, timeout: 300_000 },
);
