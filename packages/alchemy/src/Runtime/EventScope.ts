import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";

/**
 * Run one event's handler in a scope of its own, for hosts with no bridge
 * that makes one per event (polling loops, scheduled jobs).
 *
 * Unlike `Effect.scoped`, a failing finalizer is logged and ignored, as on
 * Lambda and Workers: the handler's result decides whether a message is
 * acknowledged or a job succeeded, and cleanup can't replace it. The scope
 * closes before this returns, and on interruption too.
 *
 * `isEjected` leaves open a scope a binding took over to outlive the event.
 */
export const withEventScope = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options?: {
    readonly label?: string;
    readonly isEjected?: (scope: Scope.Scope) => boolean;
  },
): Effect.Effect<A, E, Exclude<R, Scope.Scope>> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const exit = yield* restore(Effect.provideService(effect, Scope.Scope, scope)).pipe(
        Effect.exit,
      );
      if (!options?.isEjected?.(scope)) {
        yield* Scope.close(scope, exit).pipe(
          Effect.ignoreCause({
            log: "Warn",
            message: `${options?.label ?? "Event"} scope close failed`,
          }),
        );
      }
      return yield* exit;
    }),
  );
