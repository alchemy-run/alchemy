import * as cloud from "@distilled.cloud/surrealdb-cloud";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** The scopes a personal access token needs to deploy every resource. */
export const TOKEN_SCOPES = ["read:cloud", "query:cloud-instances", "write:cloud-spectron"];

/** The personal access token may not change clusters. */
export class MissingScope extends Data.TaggedError("Surrealdb.MissingScope")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

/**
 * Send a change to a cluster. SurrealDB names no scope when it refuses a
 * token, and the scope for clusters is not the one called "Manage Cloud
 * instances", so the error says which one is missing.
 */
export const write = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.catchIf(
      (error): error is E & cloud.Forbidden =>
        error instanceof cloud.Forbidden && error.message === "Insufficient scopes",
      (cause) =>
        new MissingScope({
          message:
            "SurrealDB Cloud refused to change a cluster: the personal access token lacks the " +
            "`write:cloud-spectron` scope. Create one with `surreal cloud token create <label> " +
            TOKEN_SCOPES.map((scope) => `--scope ${scope}`).join(" ") +
            "`.",
          cause,
        }),
    ),
  );
