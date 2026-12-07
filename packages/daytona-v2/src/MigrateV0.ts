import * as migration from "@distilled.cloud/daytona/v2/migration";
import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeProjectAccess } from "./DaytonaBindings.ts";
import { scopeModule, type ScopedModule } from "./internal/Scoped.ts";

export type MigrateV0Client = ScopedModule<typeof migration, never>;

/**
 * Inspect and import legacy Daytona v0 sandboxes into Daytona v2 from any
 * runtime host (`listV0Sandboxes`, `getV0MigrationSummary`,
 * `createV0SandboxImport`).
 *
 * Mints a least-privilege {@link ProjectApiKey} with `read:sandboxes` and
 * `write:sandboxes`.
 *
 * ### Listing and Importing v0 Sandboxes
 * **Example:** Check migration status from a Worker
 * ```typescript
 * const migrate = yield* DaytonaV2.MigrateV0();
 * const summary = yield* migrate.getV0MigrationSummary();
 * ```
 *
 * @binding
 * @product Migration
 */
export interface MigrateV0 extends Binding.Service<
  MigrateV0,
  "DaytonaV2.MigrateV0",
  () => Effect.Effect<MigrateV0Client>
> {}

export const MigrateV0 = Binding.Service<MigrateV0>("DaytonaV2.MigrateV0");

/** {@link MigrateV0} over Daytona v2's HTTP API; works on any host. */
export const MigrateV0Http = Layer.effect(
  MigrateV0,
  Effect.gen(function* () {
    const access = yield* makeProjectAccess;
    return Effect.fn(function* () {
      const { authorize } = yield* access("MigrateV0", ["read:sandboxes", "write:sandboxes"]);
      return scopeModule<typeof migration, never>(migration, {}, authorize);
    });
  }),
);
