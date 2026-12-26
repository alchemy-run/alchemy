import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import { ProtectedAuth0Object, toRedacted } from "./internal/Tenant.ts";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** A permission (scope) an API declares, e.g. `read:orders`. */
export interface ResourceServerScope {
  /** Value of the scope, as it appears in access tokens (e.g. `read:orders`). */
  value: string;
  /** What the scope allows, shown on the consent screen and in the dashboard. */
  description?: string;
}

/** The algorithm Auth0 signs the API's access tokens with. */
export type ResourceServerSigningAlg = auth0.SigningAlgorithmEnum;

/**
 * Dialect of the API's access tokens: `access_token` (Auth0 claims),
 * `rfc9068_profile` (IETF JWT access token profile), or their `_authz`
 * variants, which add the RBAC `permissions` claim.
 */
export type ResourceServerTokenDialect = auth0.ResourceServerTokenDialectSchemaEnum;

export interface ResourceServerProps {
  /**
   * Unique identifier of the API, used as the `audience` of token requests.
   * Auth0 never changes it after create: changing it replaces the API.
   * @default `https://${app}-${id}-${stage}-<suffix>`
   */
  identifier?: string;
  /**
   * Friendly name of the API, shown in the dashboard. Must not contain `<`
   * or `>`. Alchemy recognizes the APIs it created by their generated name,
   * so an API with a custom name is never listed by `alchemy nuke`.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * Permissions (scopes) the API declares. The list replaces the API's
   * scopes as a whole: a scope removed here is removed from the API.
   */
  scopes?: ResourceServerScope[];
  /**
   * Algorithm the API's access tokens are signed with: `RS256` (default),
   * `HS256` (with `signingSecret`), `RS512` or `PS256`.
   * @default "RS256"
   */
  signingAlg?: ResourceServerSigningAlg;
  /**
   * Secret used to sign tokens when `signingAlg` is `HS256`. Auth0 generates
   * one when it is omitted.
   */
  signingSecret?: Redacted.Redacted<string>;
  /**
   * Whether Auth0 may issue refresh tokens for the API (`offline_access`).
   * @default false
   */
  allowOfflineAccess?: boolean;
  /**
   * Lifetime, in seconds, of access tokens issued for the API from the token
   * endpoint.
   * @default 86400
   */
  tokenLifetime?: number;
  /**
   * Whether to skip the consent screen for first-party applications that
   * Auth0 can verify.
   * @default false
   */
  skipConsentForVerifiableFirstPartyClients?: boolean;
  /**
   * Whether role-based access control (RBAC) policies are enforced for the
   * API: a token carries only the scopes the user's roles grant.
   * @default false
   */
  enforcePolicies?: boolean;
  /**
   * Dialect of the API's access tokens. Use an `_authz` dialect to add the
   * RBAC `permissions` claim.
   * @default "access_token"
   */
  tokenDialect?: ResourceServerTokenDialect;
  /** Access token encryption (JWE) settings, as the Management API takes them. */
  tokenEncryption?: auth0.ResourceServerTokenEncryption;
  /** Consent policy for the API, as the Management API takes it. */
  consentPolicy?: auth0.ResourceServerConsentPolicyEnum;
  /** Rich Authorization Request (RAR) types the API accepts, as the Management API takes them. */
  authorizationDetails?: unknown[];
  /** Proof-of-possession (mTLS or DPoP) settings, as the Management API takes them. */
  proofOfPossession?: auth0.ResourceServerProofOfPossession;
  /** Which kinds of subject (users, clients) may get tokens for the API, as the Management API takes it. */
  subjectTypeAuthorization?: auth0.ResourceServerSubjectTypeAuthorization;
}

export interface ResourceServerAttributes {
  /** ID of the API (resource server). */
  resourceServerId: string;
  /** Identifier of the API: the `audience` of its tokens. */
  identifier: string;
  /** Friendly name of the API. */
  name: string;
  /** Permissions (scopes) the API declares. */
  scopes: ResourceServerScope[];
  /** Algorithm the API's access tokens are signed with. */
  signingAlg: string | undefined;
  /** Lifetime, in seconds, of access tokens issued for the API. */
  tokenLifetime: number | undefined;
  /** Whether Auth0 may issue refresh tokens for the API. */
  allowOfflineAccess: boolean;
  /** Whether RBAC policies are enforced for the API. */
  enforcePolicies: boolean;
  /** Dialect of the API's access tokens. */
  tokenDialect: string | undefined;
  /** Whether this is an Auth0 system API (the Management API). Never `true` for an API Alchemy manages. */
  isSystem: boolean;
  /**
   * The settings the props declare that Auth0 no longer holds, by Management
   * API field name (e.g. `callbacks` after a dashboard edit); empty after a
   * deploy. Drift compares attributes, so this makes it see every declared
   * setting, including those no other attribute holds. Only names, so state
   * holds no secret.
   */
  outOfSync: string[];
}

/** Props for {@link ResourceServer.lookup}: find an API this stack doesn't manage. */
export type ResourceServerLookup =
  | {
      /** The API's identifier (its token audience). */
      identifier: string;
    }
  | {
      /** The API's ID. */
      resourceServerId: string;
    };

export type ResourceServer = Resource<
  "Auth0.ResourceServer",
  ResourceServerProps,
  ResourceServerAttributes,
  never,
  Providers,
  ResourceServerLookup
>;

/**
 * An Auth0 API (resource server): something your applications request
 * access tokens for. Its `identifier` is the `audience` of those tokens, and
 * its scopes are the permissions a ClientGrant or a role can grant.
 *
 * Every setting updates in place except `identifier`, which replaces the
 * API. Auth0 APIs carry no metadata, so Alchemy recognizes the APIs it
 * created by their generated name (`${app}-${id}-${stage}-<suffix>`): an API
 * with another name is never listed by `alchemy nuke`, and one found at the
 * identifier is adopted only with `--adopt`. The tenant's own Auth0
 * Management API (a system API) is never changed or deleted.
 *
 * @see https://auth0.com/docs/get-started/apis
 *
 * ### Creating an API
 * **Example:** API with scopes
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Orders", {
 *   scopes: [
 *     { value: "read:orders", description: "Read orders" },
 *     { value: "write:orders", description: "Create and change orders" },
 *   ],
 * });
 * ```
 *
 * **Example:** API with a fixed audience
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Orders", {
 *   identifier: "https://api.example.com/orders",
 *   scopes: [{ value: "read:orders" }],
 * });
 * ```
 *
 * ### Role-based access control
 * **Example:** Enforce RBAC and add permissions to tokens
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Admin", {
 *   scopes: [{ value: "manage:users" }],
 *   enforcePolicies: true,
 *   tokenDialect: "access_token_authz",
 * });
 * ```
 *
 * ### Token settings
 * **Example:** Short-lived tokens with refresh tokens
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Mobile", {
 *   tokenLifetime: 900,
 *   allowOfflineAccess: true,
 * });
 * ```
 *
 * ### Authorizing a Machine to Machine application
 * **Example:** Grant a service some of the API's scopes
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Orders", {
 *   scopes: [{ value: "read:orders" }, { value: "write:orders" }],
 * });
 * const worker = yield* Auth0.Client("Worker", {
 *   appType: "non_interactive",
 *   grantTypes: ["client_credentials"],
 * });
 * yield* Auth0.ClientGrant("WorkerReadsOrders", {
 *   clientId: worker.clientId,
 *   audience: api.identifier,
 *   scope: ["read:orders"],
 * });
 * ```
 *
 * ### Looking up an existing API
 * `ResourceServer.lookup` references an API Alchemy doesn't manage. It is
 * read during plan and deploy, never changed or deleted.
 *
 * **Example:** Reference an API by its identifier
 * ```typescript
 * const billing = Auth0.ResourceServer.lookup({ identifier: "https://billing.example.com" });
 * ```
 *
 * @resource
 * @product APIs
 */
export const ResourceServer = Resource<ResourceServer>("Auth0.ResourceServer");

type ObservedResourceServer =
  | auth0.GetResourceServerResponseContent
  | auth0.CreateResourceServerResponseContent
  | auth0.UpdateResourceServerResponseContent
  | auth0.ResourceServer;

/**
 * The settings the props write, in the Management API's field names. Every
 * one is valid both on create and on update (`identifier` is create-only and
 * set apart; `signing_secret` is compared apart, since Auth0 returns it).
 */
type ResourceServerSettings = Partial<
  Pick<
    auth0.UpdateResourceServerRequest,
    | "name"
    | "scopes"
    | "signing_alg"
    | "allow_offline_access"
    | "token_lifetime"
    | "skip_consent_for_verifiable_first_party_clients"
    | "enforce_policies"
    | "token_dialect"
    | "token_encryption"
    | "consent_policy"
    | "authorization_details"
    | "proof_of_possession"
    | "subject_type_authorization"
  >
>;

const PAGE_SIZE = 100;

const toScopes = (scopes: ReadonlyArray<ResourceServerScope> | undefined): ResourceServerScope[] =>
  (scopes ?? []).map((scope) =>
    scope.description !== undefined
      ? { value: scope.value, description: scope.description }
      : { value: scope.value },
  );

const toAttrs = (
  rs: ObservedResourceServer,
  outOfSync: string[] = [],
): ResourceServerAttributes => ({
  outOfSync,
  resourceServerId: rs.id!,
  identifier: rs.identifier ?? "",
  name: rs.name ?? "",
  scopes: toScopes(rs.scopes),
  signingAlg: rs.signing_alg,
  tokenLifetime: rs.token_lifetime,
  allowOfflineAccess: rs.allow_offline_access === true,
  enforcePolicies: rs.enforce_policies === true,
  tokenDialect: rs.token_dialect,
  isSystem: rs.is_system === true,
});

/** The settings the props manage (props left out are left as they are). */
const desiredSettings = (news: ResourceServerProps, name: string): ResourceServerSettings => {
  const settings: ResourceServerSettings = { name };
  const set = <K extends keyof ResourceServerSettings>(
    key: K,
    value: ResourceServerSettings[K] | undefined,
  ) => {
    if (value !== undefined) settings[key] = value;
  };
  set("scopes", news.scopes !== undefined ? toScopes(news.scopes) : undefined);
  set("signing_alg", news.signingAlg);
  set("allow_offline_access", news.allowOfflineAccess);
  set("token_lifetime", news.tokenLifetime);
  set(
    "skip_consent_for_verifiable_first_party_clients",
    news.skipConsentForVerifiableFirstPartyClients,
  );
  set("enforce_policies", news.enforcePolicies);
  set("token_dialect", news.tokenDialect);
  set("token_encryption", news.tokenEncryption);
  set("consent_policy", news.consentPolicy);
  set("authorization_details", news.authorizationDetails);
  set("proof_of_possession", news.proofOfPossession);
  set("subject_type_authorization", news.subjectTypeAuthorization);
  return settings;
};

/** Scopes the props used to manage and no longer set are cleared. */
const clearedSettings = (
  news: ResourceServerProps,
  olds: ResourceServerProps | undefined,
): ResourceServerSettings =>
  olds?.scopes !== undefined && news.scopes === undefined ? { scopes: [] } : {};

/** The fields of `desired` whose observed value differs. */
const changedSettings = (
  observed: ObservedResourceServer,
  desired: ResourceServerSettings,
): ResourceServerSettings =>
  Object.fromEntries(
    Object.entries(desired).filter(
      ([key, value]) => !sameValue((observed as Record<string, unknown>)[key], value),
    ),
  ) as ResourceServerSettings;

const secretOf = (secret: string | Redacted.Redacted<string> | undefined): string | undefined => {
  const redacted = toRedacted(secret);
  return redacted === undefined ? undefined : Redacted.value(redacted);
};

/** Get an API by its ID or its (URL-encoded) identifier; `undefined` when missing. */
const getResourceServer = (idOrIdentifier: string) =>
  auth0
    .getResourceServer({ id: idOrIdentifier })
    .pipe(Effect.catchTag("ResourceServerNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of resource servers.
const listResourceServers = auth0.getResourceServers.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((servers) => Array.from(servers) as auth0.ResourceServer[]),
);

/**
 * Whether an API is one Alchemy may list for nuke: a custom API whose name
 * has the shape of an Alchemy physical name.
 */
const isAlchemyNamedResourceServer = (rs: {
  readonly is_system?: boolean | undefined;
  readonly name?: string | undefined;
}): boolean => rs.is_system !== true && hasPhysicalNameShape(rs.name);

const refuseProtected = Effect.fn(function* (rs: ObservedResourceServer) {
  if (rs.is_system === true) {
    return yield* new ProtectedAuth0Object({
      message: `Refusing to change Auth0 resource server ${rs.id} (${rs.identifier}): it is a system API.`,
    });
  }
});

/** The identity this resource claims: its name and its identifier. */
const identityOf = Effect.fn(function* (id: string, props: ResourceServerProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
    identifier:
      typeof props?.identifier === "string" ? props.identifier : `https://${physicalName}`,
  };
});

/** By the ID in state, else by the identifier this resource claims. */
const observe = Effect.fn(function* (resourceServerId: string | undefined, identifier: string) {
  if (resourceServerId !== undefined) {
    const byId = yield* getResourceServer(resourceServerId);
    if (byId !== undefined) return { rs: byId, byId: true };
  }
  const byIdentifier = yield* getResourceServer(identifier);
  return byIdentifier === undefined ? undefined : { rs: byIdentifier, byId: false };
});

export const ResourceServerProvider = () =>
  Provider.succeed(ResourceServer, {
    stables: ["resourceServerId", "identifier"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      // A defaulted identifier derives from the physical name, which is
      // stable for this resource instance, so only a changed explicit
      // identifier (or adding / removing one) replaces the API.
      if (olds !== undefined && (news.identifier ?? undefined) !== (olds.identifier ?? undefined)) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const rs = yield* getResourceServer(
        "resourceServerId" in props ? props.resourceServerId : props.identifier,
      );
      return rs === undefined ? undefined : toAttrs(rs);
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, identifier } = yield* identityOf(id, olds);
      const found = yield* observe(output?.resourceServerId, output?.identifier ?? identifier);
      if (found === undefined) return undefined;
      const changed = Object.keys(
        changedSettings(found.rs, desiredSettings(olds ?? {}, found.rs.name ?? "")),
      );
      const secret = secretOf(olds?.signingSecret);
      if (secret !== undefined && secretOf(found.rs.signing_secret) !== secret) {
        changed.push("signing_secret");
      }
      const attrs = toAttrs(found.rs, changed.sort());
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the API is ours.
      const owned =
        found.rs.is_system !== true &&
        (found.byId ||
          (previous !== undefined && previous.resourceServerId === found.rs.id) ||
          found.rs.name === physicalName);
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      return (yield* listResourceServers)
        .filter((rs) => rs.id !== undefined && isAlchemyNamedResourceServer(rs))
        .map((rs) => toAttrs(rs));
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const { name, identifier } = yield* identityOf(id, news);
      const desired = { ...clearedSettings(news, olds), ...desiredSettings(news, name) };
      const signingSecret =
        news.signingSecret !== undefined ? Redacted.value(news.signingSecret) : undefined;

      // Observe: by the ID in state, else by the identifier.
      let rs: ObservedResourceServer | undefined = (yield* observe(
        output?.resourceServerId,
        identifier,
      ))?.rs;

      // Ensure: create with every setting at once. A concurrent create of
      // the same identifier answers 409: observe the winner instead.
      if (rs === undefined) {
        rs = yield* auth0
          .createResourceServer({
            ...desired,
            name,
            identifier,
            ...(news.signingSecret !== undefined ? { signing_secret: news.signingSecret } : {}),
          })
          .pipe(
            Effect.catchTag("Conflict", (conflict) =>
              getResourceServer(identifier).pipe(
                Effect.flatMap((found) =>
                  found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
                ),
              ),
            ),
          );
      }
      yield* refuseProtected(rs);

      // Sync: PATCH only the settings that differ from what Auth0 holds
      // (scopes are replaced as a whole list).
      const changed = changedSettings(rs, desired);
      const secretChanged =
        signingSecret !== undefined && secretOf(rs.signing_secret) !== signingSecret;
      if (Object.keys(changed).length > 0 || secretChanged) {
        rs = yield* auth0.updateResourceServer({
          id: rs.id!,
          ...changed,
          ...(secretChanged ? { signing_secret: news.signingSecret } : {}),
        });
      }
      return toAttrs(rs);
    }),

    delete: Effect.fn(function* ({ output }) {
      const rs = yield* getResourceServer(output.resourceServerId);
      if (rs === undefined) return;
      yield* refuseProtected(rs);
      // Auth0 answers 204 for an API that is already gone.
      yield* auth0.deleteResourceServer({ id: output.resourceServerId });
    }),
  });
