import type {
  DeploymentMetadata,
  DocumentByName,
  FunctionMetadata,
  RequestMetadata,
  SystemDataModel,
  TransactionMetrics,
} from "convex/server";
import type { GenericId } from "convex/values";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { FunctionMeta, Reader, RequestMeta, TransactionMeta } from "./Function.ts";

/** The running function: its name, component, kind and visibility. Any function. */
export const functionMetadata: Effect.Effect<FunctionMetadata, never, FunctionMeta> =
  FunctionMeta.use((meta) => Effect.promise(() => meta.getFunctionMetadata()));

/** The deployment: its name, region and class. Any function. */
export const deploymentMetadata: Effect.Effect<DeploymentMetadata, never, FunctionMeta> =
  FunctionMeta.use((meta) => Effect.promise(() => meta.getDeploymentMetadata()));

/**
 * What this transaction has used of its limits, such as documents read. A
 * query or mutation can check it before a large read.
 */
export const transactionMetrics: Effect.Effect<TransactionMetrics, never, TransactionMeta> =
  TransactionMeta.use((meta) => Effect.promise(() => meta.getTransactionMetrics()));

/** The timestamp of the snapshot a query or mutation reads. */
export const snapshotTimestamp: Effect.Effect<bigint, never, TransactionMeta> = TransactionMeta.use(
  (meta) => Effect.sync(() => meta.getSnapshotTs()),
);

/**
 * The request a mutation or action serves: the caller's IP and user agent,
 * and the scheduled function that ran it, if one did.
 */
export const requestMetadata: Effect.Effect<RequestMetadata, never, RequestMeta> = RequestMeta.use(
  (meta) => Effect.promise(() => meta.getRequestMetadata()),
);

/** A scheduled function's row in the `_scheduled_functions` system table. */
export type ScheduledFunction = DocumentByName<SystemDataModel, "_scheduled_functions">;

/**
 * A scheduled function's state: pending, in progress, success, failed or
 * canceled. `None` once Convex has dropped its row. A query or mutation.
 *
 * **Example:** Check on a scheduled reminder
 * ```typescript
 * const reminder = yield* Convex.Meta.scheduledFunction(reminderId);
 * ```
 */
export const scheduledFunction = (
  id: GenericId<"_scheduled_functions">,
): Effect.Effect<Option.Option<ScheduledFunction>, never, Reader> =>
  Reader.use((db) =>
    Effect.promise(() => db.system.get("_scheduled_functions", id)).pipe(
      Effect.map(Option.fromNullishOr),
    ),
  );
