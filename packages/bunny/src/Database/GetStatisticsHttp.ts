import * as database from "@distilled.cloud/bunny/database";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { Database } from "./Database.ts";
import { GetStatistics } from "./GetStatistics.ts";
import type { DatabaseTimeRange } from "./GetUsage.ts";

/**
 * Runtime layer for {@link GetStatistics} over the bunny.net API, with the
 * host's scoped API key.
 *
 * @layer
 * @provides Bunny.Database.GetStatistics
 * @product Bunny Database
 */
export const GetStatisticsHttp = Layer.effect(
  GetStatistics,
  Effect.gen(function* () {
    const getStatistics = yield* BunnyBindings.withCredentials(database.getDatabaseStatisticsV3);
    const bind = yield* BunnyBindings.Bind;
    return Effect.fn(function* (db: Database) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`Bunny.Database.GetStatistics(${db})`({
          permissions: ["Database.Statistics"],
          resources: { database: [db.databaseId] },
        });
      }
      const id = yield* db.databaseId;
      return (range: DatabaseTimeRange) =>
        Effect.flatMap(id, (db_id) => getStatistics({ ...range, db_id }));
    });
  }),
);
