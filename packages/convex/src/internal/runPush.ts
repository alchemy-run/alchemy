import type { ProviderError } from "alchemy/Provider";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { InvalidConvexProject } from "./bundle/errors.ts";

/** The strategy may sequence commits, but cannot skip, retry a failure or outlive this deploy. */
export const runPush = <R, R2>(
  path: string,
  commit: (first: boolean) => Effect.Effect<void, ProviderError, R>,
  run: (push: Effect.Effect<void, ProviderError>) => Effect.Effect<void, ProviderError, R2>,
) =>
  Effect.gen(function* () {
    const owner = yield* Effect.fiberId;
    const services = yield* Effect.context<R>();
    const invalid = (message: string) => new InvalidConvexProject({ path, message });
    let closed = false;
    let committed = false;
    let failure: Cause.Cause<ProviderError> | undefined;
    const push = Effect.gen(function* () {
      if (closed || (yield* Effect.fiberId) !== owner)
        failure ??= Cause.fail(
          invalid(
            "Yield push directly in the strategy. Effect.timeout and parallel calls run it in another fiber.",
          ),
        );
      if (failure) return yield* Effect.failCause(failure);
      const exit = yield* Effect.exit(commit(!committed).pipe(Effect.provideContext(services)));
      if (Exit.isFailure(exit)) {
        failure = exit.cause;
        return yield* Effect.failCause(failure);
      }
      committed = true;
    });
    const result = yield* Effect.exit(
      Effect.suspend(() => run(push)).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            closed = true;
          }),
        ),
      ),
    );
    const cause = failure ?? (Exit.isFailure(result) ? result.cause : undefined);
    if (cause) {
      if (committed)
        yield* Effect.logWarning(
          "Convex accepted a push before the strategy failed. Code and variables may be live. Retry the same revision with the same variables before changing or reverting them.",
        );
      return yield* Effect.failCause(cause);
    }
    if (!committed) return yield* invalid("The strategy finished without pushing functions.");
  });
