import type * as glue from "@distilled.cloud/aws/glue";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { SystemTable } from "./SystemTable.ts";

/**
 * Runtime binding for `glue:GetSystemTable`.
 *
 * Reads the live status of the bound {@link SystemTable}: whether Glue is
 * publishing to it (`ACTIVE`), why provisioning failed (`StatusDetails`),
 * and the ARN of the Iceberg table that holds the data. The system table
 * type is injected from the binding. Provide the implementation with
 * `Effect.provide(AWS.Glue.GetSystemTableHttp)`.
 *
 * ### System Tables
 * **Example:** Check That a System Table Is Receiving Data
 * ```typescript
 * // init
 * const getSystemTable = yield* AWS.Glue.GetSystemTable(jobRuns);
 *
 * // runtime
 * const { Status, TableArn } = yield* getSystemTable();
 * const receiving = Status === "ACTIVE";
 * ```
 *
 * @binding
 */
export interface GetSystemTable extends Binding.Service<
  GetSystemTable,
  "AWS.Glue.GetSystemTable",
  (
    table: SystemTable,
  ) => Effect.Effect<() => Effect.Effect<glue.GetSystemTableResponse, glue.GetSystemTableError>>
> {}

export const GetSystemTable = Binding.Service<GetSystemTable>("AWS.Glue.GetSystemTable");
