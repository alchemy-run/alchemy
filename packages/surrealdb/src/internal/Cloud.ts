import * as cloud from "@distilled.cloud/surrealdb-cloud";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/**
 * SurrealDB Cloud refused a change because the credential is a personal
 * access token, which can only read.
 */
export class LoginRequired extends Data.TaggedError("Surrealdb.LoginRequired")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

/**
 * Send a change to the Cloud API. SurrealDB refuses every call that is not a
 * GET for a personal access token, with the same 403 as a missing role, so a
 * refusal without a login session names the credential.
 */
export const write = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.catchIf(
      (error): error is E & cloud.Forbidden => error instanceof cloud.Forbidden,
      (error) =>
        Effect.gen(function* () {
          const { sessionToken } = yield* yield* cloud.Credentials;
          if (sessionToken !== undefined) return yield* error;
          return yield* new LoginRequired({
            message:
              "SurrealDB Cloud refused to change a cluster: the credential is a personal access " +
              "token, which can only read. Creating, changing and deleting a cluster needs a login: " +
              "run `surreal cloud auth login`, and use the `cli` method of the Surrealdb profile.",
            cause: error,
          });
        }),
    ),
  );
