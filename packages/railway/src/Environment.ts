import { Query } from "@distilled.cloud/core/query";
import type { Config } from "@distilled.cloud/railway";
import { Credentials, GraphQLLive, Railway } from "@distilled.cloud/railway";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";

/**
 * The token in use gave no workspace: Railway rejected it as an account or
 * workspace token, or it lists no workspace. The message says which.
 */
export class RailwayWorkspaceNotFound extends Data.TaggedError("Railway.WorkspaceNotFound")<{
  /** What was wrong with the token, and where an account or workspace token goes. */
  message: string;
}> {}

/**
 * The operation needs an account or workspace token, and the credentials
 * hold a project token, which reaches one environment of one project.
 */
export class RailwayWorkspaceScopeRequired extends Data.TaggedError(
  "Railway.WorkspaceScopeRequired",
)<{
  /** Why a workspace token is required and how to switch tokens. */
  message: string;
}> {}

/**
 * Railway could not be asked for the token's workspace: a transport, gateway,
 * rate-limit or configuration failure.
 */
export class RailwayWorkspaceLookupFailed extends Data.TaggedError(
  "Railway.WorkspaceLookupFailed",
)<{
  /** The failure of the lookup. */
  cause: { readonly _tag: string; readonly message: string };
}> {
  override get message(): string {
    return `Railway could not look up the workspace for the token in use (${this.cause._tag}): ${this.cause.message}`;
  }
}

/**
 * Default Railway workspace for the current token: a workspace token's own, or
 * an account token's default
 * (`me.workspace ?? me.workspaces[0]`). Not a resource — the Environment
 * *resource* is a project-scoped deploy environment.
 */
export type RailwayWorkspace = { readonly id: string; readonly name: string };

/**
 * Fully-resolved Railway environment for a stack.
 *
 * `{ token, tokenKind, apiBaseUrl }` comes from distilled `Credentials`.
 * `workspaceId` is the token's default {@link RailwayWorkspace}, cached for the
 * layer. A project token fails it with {@link RailwayWorkspaceScopeRequired}.
 */
export type RailwayEnvironmentShape = Config & { readonly workspaceId: string };

export class RailwayEnvironment extends Context.Service<
  RailwayEnvironment,
  Effect.Effect<
    RailwayEnvironmentShape,
    RailwayWorkspaceScopeRequired | RailwayWorkspaceNotFound | RailwayWorkspaceLookupFailed
  >
>()("Railway::Environment") {
  static current = RailwayEnvironment.use((env) => env);
  readonly kind = "Environment" as const;
}

/**
 * Discover the current token's default workspace.
 *
 * Personal account tokens answer `me.workspace ?? me.workspaces[0]`.
 * Workspace/team tokens reject `me` with {@link RailwayForbidden}
 * (`Not Authorized`); fall back to `apiToken.workspaces[0]`.
 */
const meWorkspaces = Query.fn(() => {
  const me = Railway.me();
  return {
    workspace: { id: me.workspace.id, name: me.workspace.name },
    workspaces: me.workspaces.pipe(
      Query.map((workspace) => ({ id: workspace.id, name: workspace.name })),
    ),
  };
});

const tokenWorkspaces = Query.fn(() =>
  Railway.apiToken().workspaces.pipe(
    Query.map((workspace) => ({ id: workspace.id, name: workspace.name })),
  ),
);

const fetchWorkspaceFromCurrentCredentials = Effect.fn(function* () {
  const fromMe = yield* meWorkspaces().pipe(
    Effect.map((me) => (me.workspace.id !== null ? me.workspace : me.workspaces[0])),
    Effect.catchTag(["RailwayForbidden", "RailwayUnauthenticated"], () => Effect.undefined),
  );
  if (fromMe?.id != null && fromMe.id.length > 0) {
    return { id: fromMe.id, name: fromMe.name ?? "" } satisfies RailwayWorkspace;
  }

  const workspace = (yield* tokenWorkspaces().pipe(
    Effect.catchTag(["RailwayForbidden", "RailwayUnauthenticated"], () =>
      Effect.fail(
        new RailwayWorkspaceNotFound({
          message:
            "Railway rejected the account or workspace token in use (sent as Authorization: " +
            "Bearer). Check that RAILWAY_API_TOKEN or your profile holds a current one. " +
            "Project tokens go in RAILWAY_TOKEN.",
        }),
      ),
    ),
  ))[0];
  if (workspace === undefined || workspace.id.length === 0) {
    return yield* new RailwayWorkspaceNotFound({
      message:
        "Railway did not return a workspace for the token in use. Check that it is an account " +
        "or workspace token.",
    });
  }
  return { id: workspace.id, name: workspace.name } satisfies RailwayWorkspace;
});

const resolveWorkspaceFor = Effect.fn(function* (resolved: Config) {
  if (resolved.tokenKind === "project") {
    return yield* new RailwayWorkspaceScopeRequired({
      message:
        "This needs an account or workspace token, and the token in use is a project " +
        "token. RAILWAY_TOKEN takes precedence over your profile: unset it, and set " +
        "RAILWAY_API_TOKEN or use your profile.",
    });
  }
  return yield* fetchWorkspaceFromCurrentCredentials();
});

export const resolveWorkspace = Effect.fn(function* () {
  const credentials = yield* Credentials;
  const resolved = yield* credentials;
  return yield* resolveWorkspaceFor(resolved);
});

/** Current token's default workspace id. */
export const resolveWorkspaceId = Effect.fn(function* () {
  const workspace = yield* resolveWorkspace();
  return workspace.id;
});

const isNotScopeError = <E extends { readonly _tag: string }>(
  error: E,
): error is Exclude<E, RailwayWorkspaceScopeRequired | RailwayWorkspaceNotFound> =>
  error._tag !== "Railway.WorkspaceScopeRequired" && error._tag !== "Railway.WorkspaceNotFound";

/**
 * Build a `RailwayEnvironment` layer from the distilled `Credentials`
 * service. Provide this after `Credentials.fromAuthProvider()`.
 *
 * `workspaceId` is resolved from `me` and cached so Project.list /
 * Catalog do not re-hit `me` on every call.
 */
export const fromCredentials = () =>
  Layer.effect(
    RailwayEnvironment,
    Effect.gen(function* () {
      const creds = yield* Credentials;
      const http = yield* HttpClient.HttpClient;
      const resolve = yield* Cache.makeWith(
        () =>
          creds.pipe(
            Effect.flatMap((resolved) =>
              resolveWorkspaceFor(resolved).pipe(
                Effect.provide(
                  Layer.mergeAll(
                    GraphQLLive,
                    Layer.succeed(Credentials, Effect.succeed(resolved)),
                    Layer.succeed(HttpClient.HttpClient, http),
                  ),
                ),
                Effect.map((workspace) => ({ ...resolved, workspaceId: workspace.id })),
              ),
            ),
          ),
        {
          capacity: 1,
          timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
        },
      );
      return Cache.get(resolve, undefined).pipe(
        Effect.catchIf(isNotScopeError, (cause) =>
          Effect.fail(new RailwayWorkspaceLookupFailed({ cause })),
        ),
      );
    }),
  );
