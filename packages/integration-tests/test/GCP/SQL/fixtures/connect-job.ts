import * as Drizzle from "@alchemy.run/drizzle/Postgres";
import * as GCP from "@alchemy.run/gcp";
import { sql } from "drizzle-orm";
import * as Effect from "effect/Effect";
import { Db } from "./db.ts";

/**
 * Effect-native Cloud Run Job that queries the database over the Cloud SQL
 * socket `GCP.SQL.Connect` mounts. The execution succeeds only if the query
 * does. Deployed from {@link ../Bindings.test.ts}.
 */
export default class SqlConnectJob extends GCP.Run.Job<SqlConnectJob>()(
  "SqlConnectJob",
  { main: import.meta.url },
  Effect.gen(function* () {
    const { instance, database, user, password } = yield* Db;
    const connect = yield* GCP.SQL.Connect(instance, {
      database,
      user,
      passwordSecret: password,
    });
    const db = yield* Drizzle.Postgres(connect.pipe(Effect.map((info) => info.url)));
    return {
      run: db.execute(sql`SELECT 1 AS ok`).pipe(Effect.asVoid, Effect.orDie),
    };
  }).pipe(Effect.provide(GCP.SQL.ConnectHttp)),
) {}
