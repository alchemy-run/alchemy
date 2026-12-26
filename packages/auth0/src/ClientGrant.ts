import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import { currentTenant, ProtectedAuth0Object } from "./internal/Tenant.ts";
import { hasPhysicalNameShape, isAlchemyManaged } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * What kind of access the grant allows: `client` (the client-credentials
 * grant, a Machine to Machine application acting as itself) or `user` (an
 * application acting on behalf of a user).
 */
export type ClientGrantSubjectType = auth0.ClientGrantSubjectTypeEnum;

/** Whether tokens issued through the grant may carry an organization: `deny`, `allow` or `require`. */
export type ClientGrantOrganizationUsage = auth0.ClientGrantOrganizationUsageEnum;

export interface ClientGrantProps {
  /**
   * Client ID of the application the grant authorizes, e.g. a
   * `non_interactive` {@link Client}'s `clientId`. Required unless
   * `defaultFor` is set (the two are mutually exclusive). Changing it
   * replaces the grant.
   */
  clientId?: string;
  /**
   * Identifier (audience) of the API the grant gives access to, e.g. a
   * {@link ResourceServer}'s `identifier`. Changing it replaces the grant.
   */
  audience: string;
  /**
   * Scopes of the API the application may request. The list replaces the
   * grant's scopes as a whole.
   * @default []
   */
  scope?: string[];
  /**
   * What kind of access the grant allows: `client` (client credentials) or
   * `user` (on behalf of a user). Changing it replaces the grant.
   * @default "client"
   */
  subjectType?: ClientGrantSubjectType;
  /**
   * Whether tokens issued through the grant may carry an organization.
   * @default "deny"
   */
  organizationUsage?: ClientGrantOrganizationUsage;
  /**
   * Whether any organization may be used with the grant. When `false`, the
   * grant must be assigned to each organization explicitly.
   * @default false
   */
  allowAnyOrganization?: boolean;
  /** Rich Authorization Request (`authorization_details`) types the application may request. */
  authorizationDetailsTypes?: string[];
  /**
   * Whether every scope the API declares, now and later, is allowed (then
   * `scope` is ignored by Auth0).
   * @default false
   */
  allowAllScopes?: boolean;
  /**
   * Make the grant the default for a group of applications instead of one:
   * `third_party_clients` applies it to every third-party application.
   * Mutually exclusive with `clientId`. Changing it replaces the grant.
   */
  defaultFor?: auth0.ClientGrantDefaultForEnum;
}

export interface ClientGrantAttributes {
  /** ID of the client grant (`cgr_…`). */
  clientGrantId: string;
  /** Client ID of the application the grant authorizes; `undefined` for a `defaultFor` grant. */
  clientId: string | undefined;
  /** Identifier (audience) of the API the grant gives access to. */
  audience: string;
  /** Scopes the application may request. */
  scope: string[];
  /** What kind of access the grant allows. */
  subjectType: string | undefined;
  /** Whether tokens issued through the grant may carry an organization. */
  organizationUsage: string | undefined;
  /** Whether any organization may be used with the grant. */
  allowAnyOrganization: boolean;
  /** Whether this is a grant Auth0 created and manages itself. Never `true` for a grant Alchemy manages. */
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

/** Props for {@link ClientGrant.lookup}: find a grant this stack doesn't manage. */
export type ClientGrantLookup =
  | {
      /** The grant's ID (`cgr_…`). */
      clientGrantId: string;
    }
  | {
      /** Client ID of the application the grant authorizes. */
      clientId: string;
      /** Identifier (audience) of the API. */
      audience: string;
    };

/**
 * What a binding attaches to a grant: scopes the grant must allow beside
 * its `scope` prop. `Auth0Bindings` gives each binding host one grant on the
 * Management API and binds every binding's scopes onto it, so the grant
 * holds their union.
 */
export interface ClientGrantBinding {
  scope?: string[];
}

export type ClientGrant = Resource<
  "Auth0.ClientGrant",
  ClientGrantProps,
  ClientGrantAttributes,
  ClientGrantBinding,
  Providers,
  ClientGrantLookup
>;

/**
 * An Auth0 client grant: authorizes an application to request access
 * tokens for an API with a set of its scopes. A Machine to Machine
 * application (`appType: "non_interactive"`) needs one per API it calls
 * with the client-credentials grant.
 *
 * `scope` and the organization settings update in place; `clientId`,
 * `audience`, `subjectType` and `defaultFor` replace the grant.
 *
 * Client grants carry no metadata: a grant belongs to Alchemy when its
 * application or its API does (an Alchemy-marked Client, or a
 * ResourceServer with a generated name). The grant of the application the
 * deploy itself authenticates as, grants on the Auth0 Management API and
 * system grants are never changed or deleted.
 *
 * @see https://auth0.com/docs/get-started/applications/application-access-to-apis-client-grants
 *
 * ### Authorizing a Machine to Machine application
 * **Example:** Grant a service some of an API's scopes
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Orders", {
 *   scopes: [{ value: "read:orders" }, { value: "write:orders" }],
 * });
 * const worker = yield* Auth0.Client("Worker", {
 *   appType: "non_interactive",
 *   grantTypes: ["client_credentials"],
 * });
 * const grant = yield* Auth0.ClientGrant("WorkerReadsOrders", {
 *   clientId: worker.clientId,
 *   audience: api.identifier,
 *   scope: ["read:orders"],
 * });
 * ```
 *
 * ### Organizations
 * **Example:** Let tokens carry any organization
 * ```typescript
 * yield* Auth0.ClientGrant("WorkerOrgs", {
 *   clientId: worker.clientId,
 *   audience: api.identifier,
 *   scope: ["read:orders"],
 *   organizationUsage: "allow",
 *   allowAnyOrganization: true,
 * });
 * ```
 *
 * ### Looking up an existing grant
 * `ClientGrant.lookup` references a grant Alchemy doesn't manage. It is read
 * during plan and deploy, never changed or deleted.
 *
 * **Example:** Reference a grant by application and API
 * ```typescript
 * const grant = Auth0.ClientGrant.lookup({
 *   clientId: "q2n0ql8JQE7jkfboQT34nDLwDVfIJTBU",
 *   audience: "https://billing.example.com",
 * });
 * ```
 *
 * @resource
 * @product Applications
 */
export const ClientGrant = Resource<ClientGrant>("Auth0.ClientGrant");

type ObservedClientGrant =
  | auth0.GetClientGrantResponseContent
  | auth0.CreateClientGrantResponseContent
  | auth0.UpdateClientGrantResponseContent
  | auth0.ClientGrantResponseContent;

/** The settings that update in place, in the Management API's field names. */
type ClientGrantSettings = Partial<
  Pick<
    auth0.UpdateClientGrantRequest,
    | "scope"
    | "organization_usage"
    | "allow_any_organization"
    | "authorization_details_types"
    | "allow_all_scopes"
  >
>;

const PAGE_SIZE = 100;

const toAttrs = (grant: ObservedClientGrant, outOfSync: string[] = []): ClientGrantAttributes => ({
  outOfSync,
  clientGrantId: grant.id!,
  clientId: grant.client_id,
  audience: grant.audience ?? "",
  scope: [...(grant.scope ?? [])],
  subjectType: grant.subject_type,
  organizationUsage: grant.organization_usage,
  allowAnyOrganization: grant.allow_any_organization === true,
  isSystem: grant.is_system === true,
});

/** The scopes of the props, then those bindings add, once each and sorted. */
const desiredScope = (
  news: ClientGrantProps,
  bindings: ReadonlyArray<ResourceBinding<ClientGrantBinding>>,
): string[] =>
  Array.from(
    new Set([
      ...(news.scope ?? []),
      ...bindings
        .filter((binding) => (binding as { action?: string }).action !== "delete")
        .flatMap((binding) => binding.data?.scope ?? []),
    ]),
  ).sort();

/** The settings the props and bindings manage (props left out are left as they are). */
const desiredSettings = (
  news: ClientGrantProps,
  bindings: ReadonlyArray<ResourceBinding<ClientGrantBinding>>,
): ClientGrantSettings => {
  const settings: ClientGrantSettings = { scope: desiredScope(news, bindings) };
  if (news.organizationUsage !== undefined) settings.organization_usage = news.organizationUsage;
  if (news.allowAnyOrganization !== undefined) {
    settings.allow_any_organization = news.allowAnyOrganization;
  }
  if (news.authorizationDetailsTypes !== undefined) {
    settings.authorization_details_types = news.authorizationDetailsTypes;
  }
  if (news.allowAllScopes !== undefined) settings.allow_all_scopes = news.allowAllScopes;
  return settings;
};

/** Settings the props used to manage and no longer set go back to Auth0's defaults. */
const clearedSettings = (
  news: ClientGrantProps,
  olds: ClientGrantProps | undefined,
): ClientGrantSettings => {
  const cleared: ClientGrantSettings = {};
  if (olds === undefined) return cleared;
  if (olds.organizationUsage !== undefined && news.organizationUsage === undefined) {
    cleared.organization_usage = null;
  }
  if (olds.allowAnyOrganization !== undefined && news.allowAnyOrganization === undefined) {
    cleared.allow_any_organization = false;
  }
  if (
    olds.authorizationDetailsTypes !== undefined &&
    news.authorizationDetailsTypes === undefined
  ) {
    cleared.authorization_details_types = [];
  }
  if (olds.allowAllScopes !== undefined && news.allowAllScopes === undefined) {
    cleared.allow_all_scopes = false;
  }
  return cleared;
};

/** The fields of `desired` whose observed value differs. */
/**
 * The declared settings Auth0 no longer holds. `scope` is left out: bindings
 * add to it, `read` does not get them, and it is an attribute already.
 */
const outOfSyncSettings = (grant: ObservedClientGrant, olds: ClientGrantProps): string[] =>
  Object.keys(changedSettings(grant, desiredSettings(olds, [])))
    .filter((key) => key !== "scope")
    .sort();

const changedSettings = (
  observed: ObservedClientGrant,
  desired: ClientGrantSettings,
): ClientGrantSettings =>
  Object.fromEntries(
    Object.entries(desired).filter(
      ([key, value]) => !sameValue((observed as Record<string, unknown>)[key], value),
    ),
  ) as ClientGrantSettings;

const getById = (clientGrantId: string) =>
  auth0
    .getClientGrant({ id: clientGrantId })
    .pipe(Effect.catchTag("ClientGrantNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of grants.
const listGrants = (filter: Pick<auth0.GetClientGrantsRequest, "client_id" | "audience">) =>
  auth0.getClientGrants.items({ ...filter, per_page: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((grants) => Array.from(grants) as auth0.ClientGrantResponseContent[]),
  );

// Without `include_totals`, every page is a bare array.
const listClientMarkers = auth0.getClients
  .items({ per_page: PAGE_SIZE, fields: "client_id,client_metadata", include_fields: true })
  .pipe(
    Stream.runCollect,
    Effect.map((clients) => Array.from(clients) as auth0.Client[]),
  );

const listResourceServers = auth0.getResourceServers.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((servers) => Array.from(servers) as auth0.ResourceServer[]),
);

/** The identity a grant is found by: its application (or group), its API and its subject type. */
interface GrantIdentity {
  readonly clientId: string | undefined;
  readonly audience: string;
  readonly subjectType: string;
  readonly defaultFor: string | undefined;
}

const identityOf = (props: ClientGrantProps): GrantIdentity => ({
  clientId: props.clientId,
  audience: props.audience,
  subjectType: props.subjectType ?? "client",
  defaultFor: props.defaultFor,
});

const hasIdentity = (grant: ObservedClientGrant, identity: GrantIdentity): boolean =>
  (grant.client_id ?? undefined) === identity.clientId &&
  grant.audience === identity.audience &&
  (grant.subject_type ?? "client") === identity.subjectType &&
  (grant.default_for ?? undefined) === identity.defaultFor;

/** The grant at an identity, found through the list filtered by application and API. */
const findByIdentity = Effect.fn(function* (identity: GrantIdentity) {
  const grants = yield* listGrants({
    audience: identity.audience,
    ...(identity.clientId !== undefined ? { client_id: identity.clientId } : {}),
  });
  return grants.find((grant) => grant.id !== undefined && hasIdentity(grant, identity));
});

interface GrantLike {
  readonly id?: string | undefined;
  readonly is_system?: boolean | undefined;
  readonly client_id?: string | undefined;
  readonly audience?: string | undefined;
}

/** Whether a grant's application carries Alchemy's markers. */
const hasManagedClient = Effect.fn(function* (grant: GrantLike) {
  if (grant.client_id === undefined) return false;
  const client = yield* auth0
    .getClient({ id: grant.client_id, fields: "client_id,client_metadata", include_fields: true })
    .pipe(Effect.catchTag("ClientNotFound", () => Effect.undefined));
  return client !== undefined && isAlchemyManaged(client.client_metadata);
});

/**
 * Why a grant must never be changed or deleted, or `undefined` when it may be.
 * A Management API grant is allowed only for an application Alchemy manages,
 * so a stack can give its own app Management API scopes while the deploy's
 * own grant and every hand-made one stay untouched.
 */
const protectedReason = Effect.fn(function* (grant: GrantLike) {
  const tenant = yield* currentTenant;
  if (grant.is_system === true) return "it is a system grant";
  if (tenant.clientId !== undefined && grant.client_id === tenant.clientId) {
    return "it belongs to the application this deploy authenticates as";
  }
  if (grant.audience === tenant.managementAudience && !(yield* hasManagedClient(grant))) {
    return "it grants the Auth0 Management API to an application Alchemy does not manage";
  }
  return undefined;
});

const refuseProtected = Effect.fn(function* (grant: GrantLike) {
  const reason = yield* protectedReason(grant);
  if (reason !== undefined) {
    return yield* new ProtectedAuth0Object({
      message: `Refusing to change Auth0 client grant ${grant.id ?? ""} (client ${
        grant.client_id ?? "-"
      }, audience ${grant.audience}): ${reason}.`,
    });
  }
});

/**
 * Whether a grant belongs to Alchemy: its application carries Alchemy's
 * markers, or its API has an Alchemy-generated name.
 */
const isOwnedGrant = Effect.fn(function* (grant: ObservedClientGrant) {
  if (yield* hasManagedClient(grant)) return true;
  if (grant.audience === undefined) return false;
  const rs = yield* auth0
    .getResourceServer({ id: grant.audience })
    .pipe(Effect.catchTag("ResourceServerNotFound", () => Effect.undefined));
  return rs !== undefined && rs.is_system !== true && hasPhysicalNameShape(rs.name);
});

export const ClientGrantProvider = () =>
  Provider.succeed(ClientGrant, {
    stables: ["clientGrantId"],
    // A grant is deleted before its application and its API.
    nuke: { dependsOn: ["Auth0.Client", "Auth0.ResourceServer"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      const next = identityOf(news);
      const prev = identityOf(olds);
      if (
        next.clientId !== prev.clientId ||
        next.audience !== prev.audience ||
        next.subjectType !== prev.subjectType ||
        next.defaultFor !== prev.defaultFor
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const grant =
        "clientGrantId" in props
          ? yield* getById(props.clientGrantId)
          : (yield* listGrants({ client_id: props.clientId, audience: props.audience })).find(
              (g) => g.client_id === props.clientId && g.audience === props.audience,
            );
      return grant === undefined ? undefined : toAttrs(grant);
    }),

    read: Effect.fn(function* ({ olds, output, previous }) {
      if (output !== undefined) {
        const byId = yield* getById(output.clientGrantId);
        if (byId !== undefined) {
          const attrs = toAttrs(byId, olds === undefined ? [] : outOfSyncSettings(byId, olds));
          return (yield* protectedReason(byId)) === undefined ? attrs : Unowned(attrs);
        }
      }
      // Props of an interrupted create can hold holes where unresolved
      // references were stripped: without a string audience there is no
      // identity to find.
      if (olds === undefined || typeof olds.audience !== "string") return undefined;
      const found = yield* findByIdentity(identityOf(olds));
      if (found === undefined) return undefined;
      const attrs = toAttrs(found, outOfSyncSettings(found, olds));
      const owned =
        (yield* protectedReason(found)) === undefined &&
        ((previous !== undefined && previous.clientGrantId === found.id) ||
          (yield* isOwnedGrant(found)));
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const tenant = yield* currentTenant;
      // Same rules as protectedReason, checked against the listed clients
      // instead of one read per grant.
      const grants = (yield* listGrants({})).filter(
        (grant) =>
          grant.id !== undefined &&
          grant.is_system !== true &&
          (tenant.clientId === undefined || grant.client_id !== tenant.clientId),
      );
      if (grants.length === 0) return [];
      const ownedClients = new Set(
        (yield* listClientMarkers)
          .filter(
            (client) => client.client_id !== undefined && isAlchemyManaged(client.client_metadata),
          )
          .map((client) => client.client_id!),
      );
      const ownedAudiences = new Set(
        (yield* listResourceServers)
          .filter(
            (rs) =>
              rs.identifier !== undefined && rs.is_system !== true && hasPhysicalNameShape(rs.name),
          )
          .map((rs) => rs.identifier!),
      );
      return grants
        .filter((grant) => {
          const managedClient = grant.client_id !== undefined && ownedClients.has(grant.client_id);
          if (grant.audience === tenant.managementAudience) return managedClient;
          return (
            managedClient || (grant.audience !== undefined && ownedAudiences.has(grant.audience))
          );
        })
        .map((grant) => toAttrs(grant));
    }),

    reconcile: Effect.fn(function* ({ news, olds, output, bindings }) {
      const identity = identityOf(news);
      // Refuse before any write: the deploy's own grants, and Management API
      // grants to applications Alchemy doesn't manage, are never Alchemy's
      // to change.
      const desiredReason = yield* protectedReason({
        client_id: news.clientId,
        audience: news.audience,
      });
      if (desiredReason !== undefined) {
        return yield* new ProtectedAuth0Object({
          message: `Refusing to manage an Auth0 client grant for client ${
            news.clientId ?? "-"
          } on ${news.audience}: ${desiredReason}.`,
        });
      }
      const desired = {
        ...clearedSettings(news, olds),
        ...desiredSettings(news, bindings ?? []),
      };

      // Observe: by the ID in state, else by the grant's identity. A grant
      // in state whose application or API no longer matches (an upstream
      // was replaced and its new ID was unknown at plan time) is a stale
      // generation: it is deleted once its successor exists.
      let grant: ObservedClientGrant | undefined;
      let stale: ObservedClientGrant | undefined;
      if (output !== undefined) {
        const byId = yield* getById(output.clientGrantId);
        if (byId !== undefined && hasIdentity(byId, identity)) grant = byId;
        else if (byId !== undefined) stale = byId;
      }
      if (grant === undefined) grant = yield* findByIdentity(identity);

      // Ensure: create with every setting at once. A grant already at this
      // identity answers 409: take it over only when it is Alchemy's.
      if (grant === undefined) {
        grant = yield* auth0
          .createClientGrant({
            ...(news.clientId !== undefined ? { client_id: news.clientId } : {}),
            audience: news.audience,
            scope: desired.scope ?? [],
            ...(news.subjectType !== undefined ? { subject_type: news.subjectType } : {}),
            ...(news.defaultFor !== undefined ? { default_for: news.defaultFor } : {}),
            ...(desired.organization_usage != null
              ? { organization_usage: desired.organization_usage }
              : {}),
            ...(desired.allow_any_organization != null
              ? { allow_any_organization: desired.allow_any_organization }
              : {}),
            ...(desired.authorization_details_types !== undefined
              ? { authorization_details_types: desired.authorization_details_types }
              : {}),
            ...(desired.allow_all_scopes != null
              ? { allow_all_scopes: desired.allow_all_scopes }
              : {}),
          })
          .pipe(
            Effect.catchTag("Conflict", (conflict) =>
              Effect.gen(function* () {
                const found = yield* findByIdentity(identity);
                if (found === undefined || !(yield* isOwnedGrant(found))) {
                  return yield* conflict;
                }
                return found;
              }),
            ),
          );
      }
      yield* refuseProtected(grant);

      // Sync: PATCH only the settings that differ from what Auth0 holds.
      const changed = changedSettings(grant, desired);
      if (Object.keys(changed).length > 0) {
        grant = yield* auth0.updateClientGrant({ id: grant.id!, ...changed });
      }

      if (stale !== undefined && (yield* protectedReason(stale)) === undefined) {
        // Auth0 answers 204 for a grant that is already gone.
        yield* auth0.deleteClientGrant({ id: stale.id! });
      }
      return toAttrs(grant);
    }),

    delete: Effect.fn(function* ({ output }) {
      const grant = yield* getById(output.clientGrantId);
      if (grant === undefined) return;
      yield* refuseProtected(grant);
      // Auth0 answers 204 for a grant that is already gone.
      yield* auth0.deleteClientGrant({ id: output.clientGrantId });
    }),
  });
