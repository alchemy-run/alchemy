import * as spanner from "@distilled.cloud/gcp/spanner_v1";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as GCPBindings from "../GCPBindings.ts";
import { grantFor } from "../HttpBinding.ts";
import { waitForOperation } from "../Operation.ts";
import type { Database } from "./Database.ts";
import { UpdateDdl } from "./UpdateDdl.ts";

/**
 * HTTP implementation of {@link UpdateDdl}.
 *
 * @layer
 * @provides GCP.Spanner.UpdateDdl
 */
export const UpdateDdlHttp = Layer.effect(
  UpdateDdl,
  Effect.gen(function* () {
    const bind = yield* GCPBindings.Bind;
    const updateDdl = yield* GCPBindings.withCredentials(
      spanner.updateDdlProjectsInstancesDatabases,
    );
    const getOperation = yield* GCPBindings.withCredentials(
      spanner.getProjectsInstancesDatabasesOperations,
    );
    return Effect.fn(function* (database: Database) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`GCP.Spanner.UpdateDdl(${database})`({
          iam: [
            grantFor(
              { role: "roles/spanner.databaseAdmin", on: "spanner.database" },
              database.name,
            ),
          ],
        });
      }
      const name = yield* database.name;
      return Effect.fn(`GCP.Spanner.UpdateDdl(${database.LogicalId})`)(function* (
        statements: ReadonlyArray<string>,
      ) {
        if (statements.length === 0) return;
        const operation = yield* updateDdl({ statements: [...statements], database: yield* name });
        yield* waitForOperation(
          operation,
          (operationName) => getOperation({ name: operationName }),
          {
            budget: "10 minutes",
            interval: "2 seconds",
          },
        );
      });
    });
  }),
);
