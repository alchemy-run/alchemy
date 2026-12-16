import {
  DBOS,
  type StepConfig,
  type StepReservation,
  type WorkflowHandle,
  type WorkflowStatus,
} from "@dbos-inc/dbos-sdk";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

type Codec<A> = Schema.Codec<A, unknown>;
type WorkflowError = Cause.UnknownError | Schema.SchemaError;
type StartOptions = Parameters<typeof DBOS.startWorkflow>[1];

/** A native DBOS execution. Reading the result in another workflow waits durably. */
export interface Run<A, E = never> {
  readonly workflowID: string;
  readonly status: Effect.Effect<WorkflowStatus | null, Cause.UnknownError>;
  readonly result: Effect.Effect<A, E | WorkflowError>;
}

export interface RegisteredWorkflow<P, A, E> {
  readonly start: (payload: P, options?: StartOptions) => Effect.Effect<Run<A, E>, WorkflowError>;
  readonly get: (workflowID: string) => Run<A, E>;
}

/** The wire contract shared by a producer and the workers executing its jobs. */
export interface Workflow<P, A, E = never> {
  readonly name: string;
  readonly encode: (payload: P) => Effect.Effect<Schema.Json, Schema.SchemaError>;
  readonly workflowID: (payload: P) => string | undefined;
  readonly handle: (handle: WorkflowHandle<unknown>) => Run<A, E>;
  /** Bind worker services and register the implementation before launch. */
  readonly register: <R>(
    execute: (payload: P) => Effect.Effect<A, E | WorkflowError, R>,
  ) => Effect.Effect<RegisteredWorkflow<P, A, E>, Cause.UnknownError, R>;
}

// Throw rather than return a failed Exit. DBOS then records ERROR, applies step
// retries and reports failures to operators. The SDK serializes enumerable fields
// on errors, but the original prototype is lost across a process boundary.
class WorkflowFailure extends Data.TaggedError("DBOS.WorkflowFailure")<{
  readonly alchemyFailure: Schema.Json;
}> {}

const encodeFailure = <A, E, R>(effect: Effect.Effect<A, E | WorkflowError, R>, error?: Codec<E>) =>
  effect.pipe(
    Effect.catch((failure): Effect.Effect<never, E | Error> => {
      if (Cause.isUnknownError(failure))
        return Effect.fail(failure.cause instanceof Error ? failure.cause : failure);
      if (Schema.isSchemaError(failure) || !error) return Effect.fail(failure);
      return Schema.encodeEffect(Schema.toCodecJson(error))(failure).pipe(
        Effect.flatMap((value) => Effect.fail(new WorkflowFailure({ alchemyFailure: value }))),
      );
    }),
  );

const read = <A, E>(get: () => Promise<A>, error?: Codec<E>): Effect.Effect<A, E | WorkflowError> =>
  Effect.tryPromise(get).pipe(
    Effect.catch((failure): Effect.Effect<never, E | WorkflowError> => {
      const cause = failure.cause;
      if (error && cause instanceof Error && "alchemyFailure" in cause) {
        return Schema.decodeUnknownEffect(Schema.toCodecJson(error))(cause.alchemyFailure).pipe(
          Effect.flatMap(Effect.fail),
        );
      }
      return Effect.fail(failure);
    }),
  );

/**
 * Describe a native DBOS workflow. Producers only need this declaration. Register
 * the handler on every worker, then launch DBOS. The same `start` inside a
 * workflow starts a durable child. Put external I/O in `step`, and use `sleep`,
 * `now` and `randomUUID` for values that must be stable during replay.
 *
 * **Example:** Register a workflow on the worker
 * ```typescript
 * const Double = DBOS.Workflow("Double", {
 *   payload: Schema.Number,
 *   success: Schema.Number,
 *   idempotencyKey: String,
 * });
 * const double = yield* Double.register((n) => Effect.succeed(n * 2));
 * yield* DBOS.launch(application);
 * const run = yield* double.start(21);
 * return yield* run.result;
 * ```
 *
 * @primitive
 */
export const Workflow = <P, A, E = never>(
  name: string,
  options: {
    readonly payload: Codec<P>;
    readonly success: Codec<A>;
    readonly error?: Codec<E>;
    readonly idempotencyKey?: (payload: P) => string;
    readonly maxRecoveryAttempts?: number;
  },
): Workflow<P, A, E> => {
  const payload = Schema.toCodecJson(options.payload);
  const success = Schema.toCodecJson(options.success);
  const encode = Schema.encodeEffect(payload);
  const workflowID = (value: P) =>
    options.idempotencyKey && JSON.stringify([name, options.idempotencyKey(value)]);
  const handle = (run: WorkflowHandle<unknown>): Run<A, E> => ({
    workflowID: run.workflowID,
    status: Effect.tryPromise(() => run.getStatus()),
    result: read(() => run.getResult(), options.error).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(success)),
    ),
  });

  return {
    name,
    encode,
    workflowID,
    handle,
    register: <R>(execute: (payload: P) => Effect.Effect<A, E | WorkflowError, R>) =>
      Effect.gen(function* () {
        const run = Effect.runPromiseWith(yield* Effect.context<R>());
        const fn = yield* Effect.try({
          try: () =>
            DBOS.registerWorkflow(
              async (input: unknown) =>
                run(
                  Schema.decodeUnknownEffect(payload)(input).pipe(
                    Effect.flatMap(execute),
                    Effect.flatMap(Schema.encodeEffect(success)),
                    Random.withSeed(DBOS.workflowID!),
                    (effect) => encodeFailure(effect, options.error),
                  ),
                ),
              { name, maxRecoveryAttempts: options.maxRecoveryAttempts },
            ),
          catch: (cause) => new Cause.UnknownError(cause),
        });
        return {
          start: Effect.fn(function* (value: P, params?: StartOptions) {
            const input = yield* encode(value);
            const id = params?.workflowID ?? workflowID(value);
            return handle(
              yield* Effect.tryPromise(() =>
                DBOS.startWorkflow(fn, { ...params, workflowID: id })(input),
              ),
            );
          }),
          get: (id: string) => handle(DBOS.retrieveWorkflow(id)),
        };
      }),
  };
};

/** Register the target of a DBOS schedule before launch. DBOS passes its scheduled date and context. */
export const scheduledWorkflow = <P, E, R>(
  name: string,
  context: Codec<P>,
  execute: (date: Date, context: P) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    const run = Effect.runPromiseWith(yield* Effect.context<R>());
    const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(context));
    yield* Effect.try({
      try: () =>
        DBOS.registerWorkflow(
          async (date: Date, input: unknown) =>
            run(
              decode(input).pipe(
                Effect.flatMap((value) => execute(date, value)),
                Random.withSeed(DBOS.workflowID!),
              ),
            ),
          { name },
        ),
      catch: (cause) => new Cause.UnknownError(cause),
    });
  });

/**
 * Checkpoint an Effect as a native DBOS step. Use a success schema to reconstruct
 * domain types on replay and an error schema to recover typed failures. Without
 * schemas, the SDK serializes the result and errors surface as UnknownError.
 * The external operation must tolerate a retry after a crash before checkpointing.
 * A reserved step consumes one ID, so DBOS cannot use durable retries with it.
 */
export const step = <A, E, R>(
  name: string,
  execute: Effect.Effect<A, E, R>,
  options: Omit<StepConfig, "name"> & {
    readonly success?: Codec<A>;
    readonly error?: Codec<E>;
    readonly reservation?: StepReservation;
  } = {},
): Effect.Effect<A, E | WorkflowError, R> =>
  Effect.gen(function* () {
    const { success, error, reservation, ...config } = options;
    const run = Effect.runPromiseWith(yield* Effect.context<R>());
    const perform = () => {
      const status = DBOS.stepStatus;
      const signal = status?.timeoutSignal
        ? AbortSignal.any([status.timeoutSignal, status.cancelSignal])
        : status?.cancelSignal;
      return run(encodeFailure(execute, error), { signal });
    };
    const invoke = <T>(body: () => Promise<T>) =>
      reservation
        ? reservation.run(body, { ...config, name })
        : DBOS.runStep(body, { ...config, name });
    if (!success) return yield* read(() => invoke(perform), error);
    const codec = Schema.toCodecJson(success);
    const result = yield* read(
      () => invoke(async () => run(Schema.encodeEffect(codec)(await perform()))),
      error,
    );
    return yield* Schema.decodeEffect(codec)(result);
  });

/** Reserve step IDs in deterministic order before running effects concurrently. */
export const reserveStep = Effect.try({
  try: () => DBOS.reserveStep(),
  catch: (cause) => new Cause.UnknownError(cause),
});
export const sleep = (duration: Duration.Input) =>
  Effect.tryPromise(() => DBOS.sleep(Duration.toMillis(duration)));
export const now = Effect.tryPromise(() => DBOS.now());
export const randomUUID = Effect.tryPromise(() => DBOS.randomUUID());
/** Preserve the previous branch when replaying an execution that predates this change. */
export const patch = (name: string) => Effect.tryPromise(() => DBOS.patch(name));
/** Replace patch with this marker once no execution can replay the previous branch. */
export const deprecatePatch = (name: string) => Effect.tryPromise(() => DBOS.deprecatePatch(name));
