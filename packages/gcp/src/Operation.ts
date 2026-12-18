import type { ProviderService } from "alchemy/Provider";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/**
 * Shared waiter for Google long-running operations (`google.longrunning.Operation`
 * and the Compute `Operation` shape). Every provider waits through this one
 * helper so each service only states its time budget.
 *
 * NOT exported from `index.ts`.
 */

/** The subset of a long-running operation the waiter reads. */
export interface LongRunningOperation {
  name?: string;
  done?: boolean;
  /** Compute operations report `status: "DONE"` instead of `done`. */
  status?: string;
  error?: {
    code?: number;
    message?: string;
    /** Compute operations list their errors here. */
    errors?: ReadonlyArray<{ code?: string; message?: string }>;
  };
}

/** The operation finished with an error. */
export class OperationFailed extends Data.TaggedError("GCP.OperationFailed")<{
  operation: string;
  /** Numeric RPC code (google.rpc.Code), when reported. */
  code: number | undefined;
  /** Compute error code (e.g. `RESOURCE_NOT_FOUND`), when reported. */
  reason: string | undefined;
  message: string;
}> {}

/** The operation did not finish within the service's time budget. */
export class OperationTimedOut extends Data.TaggedError("GCP.OperationTimedOut")<{
  operation: string;
  budget: string;
}> {}

class OperationPending extends Data.TaggedError("GCP.OperationPending")<{
  operation: string;
}> {}

const isDone = (operation: LongRunningOperation) =>
  operation.done === true || operation.status === "DONE";

const failureOf = (operation: LongRunningOperation) => {
  const error = operation.error;
  if (error === undefined) return undefined;
  const first = error.errors?.[0];
  if (error.code === undefined && first === undefined && !error.message) {
    return undefined;
  }
  return new OperationFailed({
    operation: operation.name ?? "",
    code: error.code,
    reason: first?.code,
    message: first?.message ?? error.message ?? "operation failed",
  });
};

export interface WaitOptions {
  /**
   * How long the service may take. Use the real provisioning time for the
   * resource (Composer ~45m, AlloyDB/Cloud SQL ~20m, GKE ~20m), not a test
   * timeout.
   * @default "10 minutes"
   */
  budget?: Duration.Input;
  /** Poll interval. @default "5 seconds" */
  interval?: Duration.Input;
}

/**
 * Poll `get` until the operation is done, then fail with
 * {@link OperationFailed} if it reports an error. `get` re-reads the
 * operation by name with the service's own operations API.
 */
export const waitForOperation = <E extends { readonly _tag: string }, R>(
  operation: LongRunningOperation,
  get: (name: string) => Effect.Effect<LongRunningOperation, E, R>,
  options: WaitOptions = {},
): Effect.Effect<LongRunningOperation, E | OperationFailed | OperationTimedOut, R> => {
  const budget = Duration.fromInputUnsafe(options.budget ?? "10 minutes");
  const interval = Duration.fromInputUnsafe(options.interval ?? "5 seconds");
  const name = operation.name ?? "";
  const settle = (current: LongRunningOperation) => {
    const failed = failureOf(current);
    return failed ? Effect.fail(failed) : Effect.succeed(current);
  };
  if (isDone(operation) || name.length === 0) return settle(operation);
  const times = Math.max(1, Math.ceil(Duration.toMillis(budget) / Duration.toMillis(interval)));
  return get(name).pipe(
    Effect.flatMap((current) =>
      isDone(current)
        ? Effect.succeed(current)
        : Effect.fail(new OperationPending({ operation: name })),
    ),
    Effect.retry({
      while: (error) => error._tag === "GCP.OperationPending",
      schedule: Schedule.spaced(interval),
      times,
    }),
    Effect.catchTag("GCP.OperationPending", () =>
      Effect.fail(
        new OperationTimedOut({
          operation: name,
          budget: Duration.format(budget),
        }),
      ),
    ),
    Effect.flatMap(settle),
  );
};

/**
 * `google.rpc.Code`s an operation can end with when Google failed on its own
 * side, so the same request may succeed when sent again: `DEADLINE_EXCEEDED`
 * (4), `RESOURCE_EXHAUSTED` (8), `ABORTED` (10), `INTERNAL` (13) and
 * `UNAVAILABLE` (14). Client errors (`INVALID_ARGUMENT`, `PERMISSION_DENIED`,
 * `FAILED_PRECONDITION`, …) are never in this list.
 */
export const TRANSIENT_OPERATION_CODES: ReadonlySet<number> = new Set([4, 8, 10, 13, 14]);

/** Whether `error` is an {@link OperationFailed} with a transient code. */
export const isTransientOperationFailure = (error: {
  readonly _tag: string;
}): error is OperationFailed =>
  error._tag === "GCP.OperationFailed" &&
  "code" in error &&
  typeof error.code === "number" &&
  TRANSIENT_OPERATION_CODES.has(error.code);

/** Retries after the first attempt when an operation fails transiently. */
const TRANSIENT_RETRIES = 3;
const TRANSIENT_SPACING = "20 seconds";

/**
 * Re-run `effect` (a whole `reconcile` or `delete`) when a long-running
 * operation inside it fails with a transient code. Bounded to
 * {@link TRANSIENT_RETRIES} retries, 20s apart, each one logged. Re-running is
 * safe because reconcile and delete observe the resource before writing.
 */
export const retryTransientOperation = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
  label: string,
): Effect.Effect<A, E, R> =>
  effect.pipe(
    Effect.tapError((error) =>
      isTransientOperationFailure(error)
        ? Effect.logWarning(
            `${label}: operation ${error.operation} failed with transient code ${error.code} (${error.message}); retrying`,
          )
        : Effect.void,
    ),
    Effect.retry({
      while: isTransientOperationFailure,
      times: TRANSIENT_RETRIES,
      schedule: Schedule.spaced(TRANSIENT_SPACING),
    }),
  );

/**
 * Wrap a provider's `reconcile` and `delete` with
 * {@link retryTransientOperation}. Applied to every GCP provider in
 * `GCP.providers()`.
 */
export const withTransientOperationRetry = (
  type: string,
  provider: ProviderService,
): ProviderService => ({
  ...provider,
  reconcile: (input) => retryTransientOperation(provider.reconcile(input), `${type} reconcile`),
  delete: (input) => retryTransientOperation(provider.delete(input), `${type} delete`),
});
