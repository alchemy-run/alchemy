import * as migration from "@distilled.cloud/daytona/v2/migration";
import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import { scopeModule, type ScopedModule } from "./internal/Scoped.ts";

export type MigrateV0Client = ScopedModule<typeof migration, never>;

/**
 * Inspect and import legacy Daytona v0 sandboxes into Daytona v2 from any
 * runtime host (`listV0Sandboxes`, `getV0MigrationSummary`,
 * `createV0SandboxImport`).
 *
 * Mints a {@link ProjectApiKey} for the host with `read:sandboxes` and
 * `write:sandboxes`, bound into the host's env as `Redacted`. Daytona v2 signs
 * no workload identity a host could federate with, so a key is the only way
 * in, and its permissions are project-wide (Daytona v2 keys can't be scoped
 * to single sandboxes).
 *
 * ### Checking Migration Status
 * **Example:** A Worker that reports the v0 migration summary
 * ```typescript
 * export default class Migrate extends Cloudflare.Worker<Migrate>()(
 *   "Migrate",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const migrate = yield* DaytonaV2.MigrateV0();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const summary = yield* migrate.getV0MigrationSummary();
 *         return yield* HttpServerResponse.json(summary);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(DaytonaV2.MigrateV0Http)),
 * ) {}
 * ```
 *
 * ### Importing v0 Sandboxes
 * An imported sandbox starts without the values of its v0 secret variables
 * (`secret_env_vars`), since v0 never hands them over: set them on it.
 *
 * **Example:** Import every importable v0 sandbox on the first page
 * ```typescript
 * // init
 * const migrate = yield* DaytonaV2.MigrateV0();
 * // runtime
 * const page = yield* migrate.listV0Sandboxes({ limit: 50 });
 * const imports = yield* Effect.forEach(
 *   page.sandboxes.filter((s) => s.importable && !s.imported_sandbox_id),
 *   (s) => migrate.createV0SandboxImport({ v0_id: s.v0_id }),
 * );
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
    const bind = yield* Bind;
    return Effect.fn(function* () {
      const key = yield* bind`MigrateV0`({ permissions: ["read:sandboxes", "write:sandboxes"] });
      return scopeModule<typeof migration, never>(migration, {}, withCredentials(key));
    });
  }),
);
