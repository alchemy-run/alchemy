import * as GCPCredentials from "@alchemy.run/gcp/Credentials";
import {
  Credentials,
  fromImpersonatedServiceAccount,
  type Config,
} from "@distilled.cloud/gcp/Credentials";
import type { GCPCredentialsError } from "@distilled.cloud/gcp/Errors";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  GOOGLE_WORKSPACE_AUTH_PROVIDER_NAME,
  type GoogleWorkspaceResolvedCredentials,
} from "./AuthProvider.ts";

const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;

/**
 * The OAuth scopes each kind of resource asks for. A Workspace admin
 * allows them for the service account under Security > API controls >
 * Domain-wide delegation; only the scopes of the resources a stack uses
 * need to be allowed.
 */
export const Scopes = {
  user: [scope("admin.directory.user")],
  group: [scope("admin.directory.group")],
  orgUnit: [scope("admin.directory.orgunit")],
  domain: [scope("admin.directory.domain")],
} as const satisfies Record<string, ReadonlyArray<string>>;

export type ScopeSet = keyof typeof Scopes;

/**
 * Delegated Google credentials, one cached token per {@link ScopeSet}.
 * Each token acts as the profile's Workspace administrator.
 */
export class Delegation extends Context.Service<
  Delegation,
  {
    readonly credentials: (scopes: ScopeSet) => Effect.Effect<Config, GCPCredentialsError>;
  }
>()("GoogleWorkspace.Delegation") {}

/**
 * Runs a distilled Admin SDK call with a token for `scopes`.
 */
export const delegated =
  (scopes: ScopeSet) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, Exclude<R, Credentials> | Delegation> =>
    Effect.flatMap(Delegation, (delegation) =>
      Effect.provideService(effect, Credentials, delegation.credentials(scopes)),
    );

/**
 * {@link Delegation} from the `GoogleWorkspace` profile entry. The GCP
 * profile entry's credentials sign the delegated JWT through IAM
 * Credentials, so no service-account key is needed.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Delegation,
    Effect.gen(function* () {
      const layerScope = yield* Effect.scope;
      const source = Layer.succeed(Credentials, yield* Credentials);
      const workspace = yield* lazyCredentials<
        GoogleWorkspaceResolvedCredentials,
        GCPCredentialsError
      >()(GOOGLE_WORKSPACE_AUTH_PROVIDER_NAME, (resolved) => resolved);
      const make = Effect.fn(function* (scopes: ScopeSet) {
        const { serviceAccount, subject } = yield* workspace;
        const context = yield* Layer.buildWithScope(
          fromImpersonatedServiceAccount({
            source,
            serviceAccountEmail: serviceAccount,
            subject,
            scopes: Scopes[scopes],
          }),
          layerScope,
        );
        return Context.get(context, Credentials);
      });
      const tokens = {} as Record<
        ScopeSet,
        Effect.Effect<Effect.Effect<Config, GCPCredentialsError>, GCPCredentialsError>
      >;
      for (const key of Object.keys(Scopes) as ScopeSet[]) {
        tokens[key] = yield* Effect.cached(make(key));
      }
      return {
        credentials: (scopes) => Effect.flatMap(tokens[scopes], (credentials) => credentials),
      };
    }),
  ).pipe(Layer.provide(GCPCredentials.fromAuthProvider()));
