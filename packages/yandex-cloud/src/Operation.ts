import * as operation from "@distilled.cloud/yandex-cloud/operation";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/**
 * gRPC status codes a finished operation's `error.code` can carry, for the
 * ones lifecycles branch on.
 */
export const GrpcCode = {
  NotFound: 5,
  AlreadyExists: 6,
  PermissionDenied: 7,
  FailedPrecondition: 9,
} as const;

/**
 * A long-running operation finished with an error. `code` is its gRPC status
 * code (`6` = `ALREADY_EXISTS`, `9` = `FAILED_PRECONDITION`).
 */
export class OperationFailed extends Data.TaggedError("YandexCloud.OperationFailed")<{
  readonly operationId: string;
  readonly description: string;
  readonly code: number;
  readonly message: string;
}> {}

/** A create operation finished with `ALREADY_EXISTS`: a concurrent create won the race. */
export class OperationAlreadyExists extends Data.TaggedError("YandexCloud.OperationAlreadyExists")<{
  readonly operationId: string;
  readonly description: string;
  readonly message: string;
}> {}

/** An operation finished with `NOT_FOUND`: its target is already gone. */
export class OperationNotFound extends Data.TaggedError("YandexCloud.OperationNotFound")<{
  readonly operationId: string;
  readonly description: string;
  readonly message: string;
}> {}

/** The operation did not finish within the lifecycle's time budget. */
export class OperationTimeout extends Data.TaggedError("YandexCloud.OperationTimeout")<{
  readonly operationId: string;
  readonly description: string;
  readonly message: string;
}> {}

/** The fields of an `Operation` every Yandex Cloud mutation returns. */
export interface OperationLike {
  readonly id: string;
  readonly description?: string;
  readonly done: boolean;
  readonly metadata?: unknown;
  readonly error?: { readonly code: number; readonly message: string } | undefined;
  readonly response?: unknown;
}

export interface WaitOptions {
  /**
   * How long the operation may run, e.g. seconds for a label update and
   * minutes for a managed database cluster.
   * @default "5 minutes"
   */
  readonly timeout?: Duration.Input;
}

/**
 * Wait for a Yandex Cloud operation to finish. Returns the finished
 * operation (its `metadata` names the target resource, its `response` is the
 * resource for a create/update). Fails with {@link OperationAlreadyExists}
 * or {@link OperationNotFound} for those gRPC codes, {@link OperationFailed}
 * for any other error, and {@link OperationTimeout} when it ran past
 * `timeout`.
 *
 * Every lifecycle that starts an operation waits for it here, so `reconcile`
 * returns only once the cloud reports the resource usable.
 */
export const waitOperation = Effect.fn("YandexCloud.waitOperation")(function* (
  started: OperationLike,
  options: WaitOptions = {},
) {
  const timeout = Duration.fromInputUnsafe(options.timeout ?? "5 minutes");
  const description = started.description ?? "";
  const finished = started.done
    ? started
    : yield* operation.getOperation({ operationId: started.id }).pipe(
        Effect.repeat({
          // Most operations finish within seconds; clusters take minutes.
          schedule: Schedule.min([
            Schedule.exponential("500 millis", 1.5),
            Schedule.spaced("10 seconds"),
          ]),
          until: (op) => op.done,
        }),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new OperationTimeout({
                operationId: started.id,
                description,
                message: `Yandex Cloud operation ${started.id} (${description}) did not finish within ${Duration.format(timeout)}`,
              }),
            ),
        }),
      );
  if (finished.error !== undefined && finished.error.code === GrpcCode.AlreadyExists) {
    return yield* new OperationAlreadyExists({
      operationId: started.id,
      description,
      message: finished.error.message,
    });
  }
  if (finished.error !== undefined && finished.error.code === GrpcCode.NotFound) {
    return yield* new OperationNotFound({
      operationId: started.id,
      description,
      message: finished.error.message,
    });
  }
  if (finished.error !== undefined && finished.error.code !== 0) {
    return yield* new OperationFailed({
      operationId: started.id,
      description,
      code: finished.error.code,
      message: finished.error.message,
    });
  }
  return finished;
});
