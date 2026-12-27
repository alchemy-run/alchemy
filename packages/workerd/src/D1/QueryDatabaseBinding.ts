import { bindingName } from "alchemy/Util/BindingName";
import { makeD1Client } from "alchemy/Workers/Workerd/D1";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeNativeBinding } from "../internal/NativeBinding.ts";
import type { Database } from "./Database.ts";
import { QueryDatabase } from "./QueryDatabase.ts";

/** Implementation of the {@link QueryDatabase} binding over the Worker's native D1 binding. */
export const QueryDatabaseBinding = Layer.effect(
  QueryDatabase,
  Effect.suspend(() =>
    makeNativeBinding({
      binding: (database: Database) => ({
        type: "d1",
        name: bindingName(database),
        database: database.databaseName,
        migrations: database.migrations,
      }),
      makeClient: makeD1Client,
    }),
  ),
);
