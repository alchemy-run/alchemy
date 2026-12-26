import { bindingName } from "alchemy/Util/BindingName";
import { makeD1Client } from "alchemy/Workers/Workerd/D1";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Worker, WorkerEnvironment } from "../Workers/Worker.ts";
import type { Database } from "./Database.ts";
import { QueryDatabase } from "./QueryDatabase.ts";

export const QueryDatabaseBinding = Layer.effect(
  QueryDatabase,
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;

    return Effect.fn(function* (database: Database) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* host.bind`${database}`({
          bindings: [
            {
              type: "d1",
              name: bindingName(database),
              databaseId: database.databaseId,
            },
          ],
        });
      }

      return makeD1Client(env, bindingName(database));
    });
  }),
);
