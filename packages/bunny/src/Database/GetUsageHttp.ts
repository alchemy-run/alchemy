import * as database from "@distilled.cloud/bunny/database";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { Database } from "./Database.ts";
import { type DatabaseTimeRange, GetUsage } from "./GetUsage.ts";

/**
 * Runtime layer for {@link GetUsage} over the bunny.net API, with the host's
 * scoped API key.
 *
 * @layer
 * @provides Bunny.Database.GetUsage
 * @product Bunny Database
 */
export const GetUsageHttp = Layer.effect(
  GetUsage,
  Effect.gen(function* () {
    const getUsage = yield* BunnyBindings.withCredentials(database.getDatabaseUsageV3);
    const bind = yield* BunnyBindings.Bind;
    return Effect.fn(function* (db: Database) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`Bunny.Database.GetUsage(${db})`({
          permissions: ["Database.Statistics"],
          resources: { database: [db.databaseId] },
        });
      }
      const id = yield* db.databaseId;
      return (range: DatabaseTimeRange) =>
        Effect.flatMap(id, (db_id) => getUsage({ ...range, db_id }));
    });
  }),
);
