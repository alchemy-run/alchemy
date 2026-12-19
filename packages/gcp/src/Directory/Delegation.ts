import {
  Credentials,
  fromImpersonatedServiceAccount,
  type Config as CredentialsConfig,
} from "@distilled.cloud/gcp/Credentials";
import { GCPCredentialsError } from "@distilled.cloud/gcp/Errors";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  GCP_AUTH_PROVIDER_NAME,
  GOOGLE_WORKSPACE_ADMIN_ENV,
  GOOGLE_WORKSPACE_SERVICE_ACCOUNT_ENV,
  type GcpResolvedCredentials,
  type GcpWorkspaceDelegation,
} from "../AuthProvider.ts";

const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;

/**
 * The OAuth scopes each kind of `GCP.Directory` resource asks for. A
 * Workspace admin allows them for the service account under Security >
 * API controls > Domain-wide delegation; only the scopes of the resources
 * a stack uses need to be allowed.
 */
export const DirectoryScopes = {
  user: [scope("admin.directory.user")],
  group: [scope("admin.directory.group")],
  orgUnit: [scope("admin.directory.orgunit")],
  domain: [scope("admin.directory.domain")],
} as const satisfies Record<string, ReadonlyArray<string>>;

export type DirectoryScopeSet = keyof typeof DirectoryScopes;

/**
 * Google credentials that act as the profile's Workspace administrator,
 * one cached token per {@link DirectoryScopeSet}. Every other GCP
 * resource keeps using the profile's own credentials.
 */
export class WorkspaceDelegation extends Context.Service<
  WorkspaceDelegation,
  {
    readonly credentials: (
      scopes: DirectoryScopeSet,
    ) => Effect.Effect<CredentialsConfig, GCPCredentialsError>;
  }
>()("GCP.Directory.WorkspaceDelegation") {}

/**
 * Runs a distilled Admin SDK call as the profile's Workspace administrator,
 * with a token for `scopes` only.
 */
export const delegated =
  (scopes: DirectoryScopeSet) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, Exclude<R, Credentials> | WorkspaceDelegation> =>
    Effect.flatMap(WorkspaceDelegation, (delegation) =>
      Effect.provideService(effect, Credentials, delegation.credentials(scopes)),
    );

const notConfigured = new GCPCredentialsError({
  message: `GCP.Directory resources act as a Google Workspace administrator. Set workspaceAdmin and workspaceServiceAccount on the GCP profile (alchemy profile edit --reconfigure GCP), or ${GOOGLE_WORKSPACE_ADMIN_ENV} and ${GOOGLE_WORKSPACE_SERVICE_ACCOUNT_ENV}.`,
});

/**
 * {@link WorkspaceDelegation} acting as `workspace.admin` through
 * `workspace.serviceAccount`. The `Credentials` in context sign the
 * delegated JWT through IAM Credentials, so no service-account key is
 * needed.
 */
const make = (workspace: Effect.Effect<GcpWorkspaceDelegation | undefined, GCPCredentialsError>) =>
  Layer.effect(
    WorkspaceDelegation,
    Effect.gen(function* () {
      const layerScope = yield* Effect.scope;
      const source = Layer.succeed(Credentials, yield* Credentials);
      const mint = Effect.fn(function* (scopes: DirectoryScopeSet) {
        const delegation = yield* workspace;
        if (delegation?.admin === undefined || delegation.serviceAccount === undefined) {
          return yield* notConfigured;
        }
        const context = yield* Layer.buildWithScope(
          fromImpersonatedServiceAccount({
            source,
            serviceAccountEmail: delegation.serviceAccount,
            subject: delegation.admin,
            scopes: DirectoryScopes[scopes],
          }),
          layerScope,
        );
        return Context.get(context, Credentials);
      });
      const tokens = {} as Record<
        DirectoryScopeSet,
        Effect.Effect<Effect.Effect<CredentialsConfig, GCPCredentialsError>, GCPCredentialsError>
      >;
      for (const key of Object.keys(DirectoryScopes) as DirectoryScopeSet[]) {
        tokens[key] = yield* Effect.cached(mint(key));
      }
      return {
        credentials: (scopes) => Effect.flatMap(tokens[scopes], (credentials) => credentials),
      };
    }),
  );

/**
 * {@link WorkspaceDelegation} from the GCP profile's `workspaceAdmin` and
 * `workspaceServiceAccount` (or the environment, when the profile is
 * overridden by it).
 */
export const fromAuthProvider = () =>
  Layer.unwrap(
    lazyCredentials<GcpResolvedCredentials, GCPCredentialsError>()(
      GCP_AUTH_PROVIDER_NAME,
      (resolved) => resolved.workspace,
    ).pipe(Effect.map(make)),
  );

/**
 * {@link WorkspaceDelegation} from `GOOGLE_WORKSPACE_ADMIN` and
 * `GOOGLE_WORKSPACE_SERVICE_ACCOUNT`, for credentials provided from
 * outside a profile.
 */
export const fromEnvironment = () =>
  make(
    Effect.all({
      admin: Config.option(Config.String(GOOGLE_WORKSPACE_ADMIN_ENV)),
      serviceAccount: Config.option(Config.String(GOOGLE_WORKSPACE_SERVICE_ACCOUNT_ENV)),
    }).pipe(
      Effect.map(({ admin, serviceAccount }) => ({
        admin: Option.getOrUndefined(admin),
        serviceAccount: Option.getOrUndefined(serviceAccount),
      })),
      Effect.mapError(
        (cause) =>
          new GCPCredentialsError({
            message: `Could not read ${GOOGLE_WORKSPACE_ADMIN_ENV} or ${GOOGLE_WORKSPACE_SERVICE_ACCOUNT_ENV}: ${cause.message}`,
          }),
      ),
    ),
  );
