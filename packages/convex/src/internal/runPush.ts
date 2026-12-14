import type { ProviderError } from "alchemy/Provider";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { InvalidConvexProject } from "./bundle/errors.ts";

/** The workflow may sequence commits, but cannot skip, retry a failure or outlive this deploy. */
export const runPush = <R, R2>(
  path: string,
  commit: (first: boolean) => Effect.Effect<void, ProviderError, R>,
  workflow: (push: Effect.Effect<void, ProviderError>) => Effect.Effect<void, ProviderError, R2>,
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
        return yield* invalid("Run push directly in the deployment workflow.");
      if (failure) return yield* Effect.failCause(failure);
      const exit = yield* Effect.exit(commit(!committed).pipe(Effect.provideContext(services)));
      if (Exit.isFailure(exit)) {
        failure = exit.cause;
        return yield* Effect.failCause(failure);
      }
      committed = true;
    });
    const result = yield* Effect.exit(
      Effect.suspend(() => workflow(push)).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            closed = true;
          }),
        ),
      ),
    );
    if (failure) return yield* Effect.failCause(failure);
    if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
    if (!committed) return yield* invalid("The workflow finished without pushing functions.");
  });
