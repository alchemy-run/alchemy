import * as migration from "@distilled.cloud/daytona/v2/migration";
import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import { scopeModule, type ScopedModule } from "./internal/Scoped.ts";

export interface MigrateV0Client extends ScopedModule<typeof migration, never> {}

/**
 * Move sandboxes from Daytona's v0 API into the project, from any runtime
 * host: list the organization's v0 sandboxes (and whether each can be
 * imported), read the migration summary, and import one. An import creates
 * a project sandbox from the v0 sandbox's latest backup and labels the
 * original `daytona.io/migrated-to`; repeating it returns the earlier import.
 *
 * Imports go into the organization's default project only; another project
 * fails with `V0MigrationDefaultProjectOnly`. A v0 sandbox's secret values
 * never come over: the import lists their names in `secret_env_vars`, to set
 * on the new sandbox.
 *
 * Mints an {@link ApiKey} for the host with `read:sandboxes` and
 * `write:sandboxes`, bound into the host's env as `Redacted`.
 *
 * ### Importing v0 Sandboxes
 * **Example:** Import every importable v0 sandbox
 * ```typescript
 * // init
 * const v0 = yield* Daytona.MigrateV0();
 * // runtime
 * const { sandboxes } = yield* v0.listV0Sandboxes();
 * for (const box of sandboxes.filter((s) => s.importable && !s.imported_sandbox_id)) {
 *   const imported = yield* v0.createV0SandboxImport({ v0_id: box.v0_id });
 *   // imported.sandbox_id is the new project sandbox
 * }
 * ```
 *
 * ### Checking Progress
 * **Example:** How much of the organization has moved
 * ```typescript
 * const summary = yield* v0.getV0MigrationSummary();
 * // summary.sandboxes_imported, summary.images_to_convert, …
 * ```
 *
 * @binding
 * @product Sandbox
 */
export interface MigrateV0 extends Binding.Service<
  MigrateV0,
  "Daytona.MigrateV0",
  () => Effect.Effect<MigrateV0Client>
> {}

export const MigrateV0 = Binding.Service<MigrateV0>("Daytona.MigrateV0");

/** {@link MigrateV0} over Daytona's HTTP API; works on any host. */
export const MigrateV0Http = Layer.effect(
  MigrateV0,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* () {
      const key = yield* bind`MigrateV0`({
        permissions: ["read:sandboxes", "write:sandboxes"],
      });
      return scopeModule<typeof migration, never>(
        migration,
        {},
        withCredentials(key),
      ) satisfies MigrateV0Client;
    });
  }),
);
