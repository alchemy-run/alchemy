import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/** A Daytona v2 object did not reach the status it was waiting for. */
export class StateTimeout extends Data.TaggedError("DaytonaV2.StateTimeout")<{
  readonly kind: string;
  readonly id: string;
  readonly want: readonly string[];
  readonly last: string | undefined;
}> {
  override get message() {
    return `Daytona v2 ${this.kind} ${this.id} did not reach ${this.want.join(" | ")} (last status: ${this.last ?? "unknown"})`;
  }
}

/** A Daytona v2 object reached a failure status. */
export class StateFailed extends Data.TaggedError("DaytonaV2.StateFailed")<{
  readonly kind: string;
  readonly id: string;
  readonly status: string;
  readonly reason: string | undefined;
}> {
  override get message() {
    return `Daytona v2 ${this.kind} ${this.id} is ${this.status}${this.reason ? `: ${this.reason}` : ""}`;
  }
}

/**
 * Poll `observe` until its `status` is one of `want`, failing fast on one of
 * `fail`. Bounded by `budget` (spaced polls, capped at 5 s apart).
 */
export const waitForStatus = <A extends { readonly status?: string | undefined }, E, R>(options: {
  readonly kind: string;
  readonly id: string;
  readonly observe: Effect.Effect<A, E, R>;
  readonly want: readonly string[];
  readonly fail?: readonly string[];
  readonly reason?: (a: A) => string | null | undefined;
  readonly budget?: Duration.Input;
}): Effect.Effect<A, E | StateTimeout | StateFailed, R> => {
  const budget = Duration.fromInputUnsafe(options.budget ?? "5 minutes");
  const fail = options.fail ?? ["failed", "error", "lost"];
  let last: string | undefined;
  return options.observe.pipe(
    Effect.flatMap((a) => {
      last = a.status;
      if (a.status !== undefined && fail.includes(a.status)) {
        return Effect.fail(
          new StateFailed({
            kind: options.kind,
            id: options.id,
            status: a.status,
            reason: options.reason?.(a) ?? undefined,
          }),
        );
      }
      return Effect.succeed(a);
    }),
    Effect.repeat({
      schedule: Schedule.min([
        Schedule.exponential("500 millis", 1.5),
        Schedule.spaced("5 seconds"),
      ]).pipe(Schedule.upTo({ duration: budget })),
      until: (a) => a.status !== undefined && options.want.includes(a.status),
    }),
    Effect.flatMap((a) =>
      a.status !== undefined && options.want.includes(a.status)
        ? Effect.succeed(a)
        : Effect.fail(
            new StateTimeout({ kind: options.kind, id: options.id, want: options.want, last }),
          ),
    ),
  );
};

/** Poll until `exists` reports false (a typed not-found mapped to `false`). */
export const waitUntilGone = <E, R>(
  kind: string,
  id: string,
  exists: Effect.Effect<boolean, E, R>,
  budget: Duration.Input = "2 minutes",
): Effect.Effect<void, E | StateTimeout, R> =>
  exists.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds").pipe(
        Schedule.upTo({ duration: Duration.fromInputUnsafe(budget) }),
      ),
      until: (present) => !present,
    }),
    Effect.flatMap((present) =>
      present
        ? Effect.fail(new StateTimeout({ kind, id, want: ["deleted"], last: "present" }))
        : Effect.void,
    ),
  );

/** Whole seconds, for Daytona v2's lifecycle policy and wait timeouts. */
export const toSeconds = (d: Duration.Input | undefined): number | undefined =>
  d === undefined ? undefined : Math.ceil(Duration.toSeconds(Duration.fromInputUnsafe(d)));

/** Whole milliseconds, for Daytona v2's process timeouts. */
export const toMillis = (d: Duration.Input | undefined): number | undefined =>
  d === undefined ? undefined : Math.ceil(Duration.toMillis(Duration.fromInputUnsafe(d)));
