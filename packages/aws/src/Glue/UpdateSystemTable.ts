import type * as glue from "@distilled.cloud/aws/glue";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { SystemTable } from "./SystemTable.ts";

/**
 * Request for {@link UpdateSystemTable}: the bound table's type is
 * injected.
 */
export interface UpdateSystemTableRequest extends Omit<
  glue.UpdateSystemTableRequest,
  "SystemTableType" | "AdditionalConfiguration"
> {}

/**
 * Runtime binding for `glue:UpdateSystemTable`.
 *
 * Turns the bound {@link SystemTable} on (`ENABLE`, optionally with a new
 * `EncryptionConfiguration`) or off (`DISABLE`) from a running function.
 * Glue provisions the table in the background, so read the result with
 * `GetSystemTable`. Turning off a table that is already off succeeds. While
 * the table's storage is still changing from an earlier update the call
 * fails with the typed `ConcurrentModificationException`.
 *
 * The system table resource owns the setting: a deploy turns a table this
 * binding turned off back on. Provide the implementation with
 * `Effect.provide(AWS.Glue.UpdateSystemTableHttp)`.
 *
 * ### System Tables
 * **Example:** Pause Publishing to a System Table
 * ```typescript
 * // init
 * const updateSystemTable = yield* AWS.Glue.UpdateSystemTable(jobRuns);
 * const getSystemTable = yield* AWS.Glue.GetSystemTable(jobRuns);
 *
 * // runtime
 * yield* updateSystemTable({ Action: "DISABLE" });
 * const { Status } = yield* getSystemTable();
 * ```
 *
 * @binding
 */
export interface UpdateSystemTable extends Binding.Service<
  UpdateSystemTable,
  "AWS.Glue.UpdateSystemTable",
  (
    table: SystemTable,
  ) => Effect.Effect<
    (
      request: UpdateSystemTableRequest,
    ) => Effect.Effect<glue.UpdateSystemTableResponse, glue.UpdateSystemTableError>
  >
> {}

export const UpdateSystemTable = Binding.Service<UpdateSystemTable>("AWS.Glue.UpdateSystemTable");
