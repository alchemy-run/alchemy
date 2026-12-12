import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import {
  desiredMetadata,
  hasOwnMarkers,
  isAlchemyManaged,
  organizationMetadataKeys,
  userMetadata,
} from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Colors of an organization's login page. */
export interface OrganizationBrandingColors {
  /** Primary color, as a hex code such as `#0059d6`. */
  primary: string;
  /** Background color of the login page, as a hex code such as `#000000`. */
  pageBackground: string;
}

/** An organization's login page branding. */
export interface OrganizationBranding {
  /** URL of the logo shown on the login page. Must be HTTPS. */
  logoUrl?: string;
  /** Colors of the login page. */
  colors?: OrganizationBrandingColors;
}

/** A connection the organization's members log in with. */
export interface OrganizationEnabledConnection {
  /** ID of the connection (`con_…`), e.g. a {@link Connection}'s `connectionId`. */
  connectionId: string;
  /**
   * Whether a user who logs in with the connection becomes a member of the
   * organization automatically.
   * @default false
   */
  assignMembershipOnLogin?: boolean;
  /**
   * Whether the organization's login page shows a button for the
   * connection. When `false`, it is reachable through home realm discovery
   * only. Only enterprise connections (`samlp`, `oidc`, `okta`…) accept
   * `false`.
   * @default true
   */
  showAsButton?: boolean;
  /**
   * Whether users may sign up through the organization's login page with
   * the connection (database connections only; needs
   * `assignMembershipOnLogin`).
   * @default false
   */
  isSignupEnabled?: boolean;
}

export interface OrganizationProps {
  /**
   * Name of the organization, unique in the tenant and used in login URLs
   * (`organization=<name>`). Lowercase letters, digits, `-` and `_`, at most
   * 50 characters. Updates in place.
   * @default `${app}-${id}-${stage}-<suffix>`, lowercased and cut to 50 characters
   */
  name?: string;
  /** Friendly name of the organization, shown on its login page. */
  displayName?: string;
  /** Logo and colors of the organization's login page. */
  branding?: OrganizationBranding;
  /**
   * Your own metadata, readable by Actions and in tokens. Keys are letters,
   * digits and `_`, starting with a letter or digit. Auth0 allows 25 keys
   * per organization and Alchemy uses 3 (`alchemy_stack`, `alchemy_stage`,
   * `alchemy_id`), so 22 are left. Values are at most 255 characters. A key
   * removed here is removed from the organization.
   */
  metadata?: Record<string, string>;
  /**
   * Connections the organization's members log in with, with their
   * settings. The list replaces the organization's enabled connections as a
   * whole: a connection removed here is disabled for the organization. When
   * it is left out, the enabled connections are left as they are (unless an
   * earlier deploy set them, then they are disabled).
   */
  enabledConnections?: OrganizationEnabledConnection[];
}

/** A connection enabled for the organization, with every setting Auth0 holds. */
export interface OrganizationEnabledConnectionAttributes {
  /** ID of the connection. */
  connectionId: string;
  /** Whether a user who logs in with the connection becomes a member automatically. */
  assignMembershipOnLogin: boolean;
  /** Whether the organization's login page shows a button for the connection. */
  showAsButton: boolean;
  /** Whether users may sign up through the organization's login page. */
  isSignupEnabled: boolean;
}

export interface OrganizationAttributes {
  /** ID of the organization (`org_…`). */
  organizationId: string;
  /** Name of the organization. */
  name: string;
  /** Friendly name of the organization. */
  displayName: string | undefined;
  /** Your own metadata, without Alchemy's markers. */
  metadata: Record<string, string>;
  /** Connections enabled for the organization, sorted by connection ID. */
  enabledConnections: OrganizationEnabledConnectionAttributes[];
}

/** Props for {@link Organization.lookup}: find an organization this stack doesn't manage. */
export type OrganizationLookup =
  | {
      /** The organization's ID (`org_…`). */
      organizationId: string;
    }
  | {
      /** The organization's name. */
      name: string;
    };

export type Organization = Resource<
  "Auth0.Organization",
  OrganizationProps,
  OrganizationAttributes,
  never,
  Providers,
  OrganizationLookup
>;

/**
 * An Auth0 organization: one of a B2B application's customers, with its own
 * login page branding, the connections its members log in with, and
 * metadata your Actions read.
 *
 * Every setting updates in place, the name included. Members, their roles
 * and invitations are runtime data, not part of the resource.
 *
 * Alchemy marks the organizations it creates with three `metadata` keys
 * (`alchemy_stack`, `alchemy_stage`, `alchemy_id`: organization metadata
 * keys can't hold `:`); an organization
 * without them is never listed, adopted without `--adopt`, or deleted by
 * nuke.
 *
 * @see https://auth0.com/docs/manage-users/organizations
 *
 * ### Creating an organization
 * **Example:** Organization with a generated name
 * ```typescript
 * const acme = yield* Auth0.Organization("Acme", {
 *   displayName: "Acme Corp",
 * });
 * ```
 *
 * **Example:** Organization with a fixed name and branding
 * ```typescript
 * const acme = yield* Auth0.Organization("Acme", {
 *   name: "acme",
 *   displayName: "Acme Corp",
 *   branding: {
 *     logoUrl: "https://acme.example.com/logo.png",
 *     colors: { primary: "#0059d6", pageBackground: "#ffffff" },
 *   },
 * });
 * ```
 *
 * ### Enabling connections
 * **Example:** Members log in with a database connection and join on first login
 * ```typescript
 * const users = yield* Auth0.Connection("Users", { strategy: "auth0" });
 * const acme = yield* Auth0.Organization("Acme", {
 *   displayName: "Acme Corp",
 *   enabledConnections: [
 *     {
 *       connectionId: users.connectionId,
 *       assignMembershipOnLogin: true,
 *       isSignupEnabled: true,
 *     },
 *   ],
 * });
 * ```
 *
 * ### Metadata
 * **Example:** Metadata an Action adds to tokens
 * ```typescript
 * const acme = yield* Auth0.Organization("Acme", {
 *   metadata: { plan: "enterprise", region: "eu" },
 * });
 * ```
 *
 * ### Looking up an existing organization
 * `Organization.lookup` references an organization Alchemy doesn't manage.
 * It is read during plan and deploy, never changed or deleted.
 *
 * **Example:** Reference an organization by name
 * ```typescript
 * const acme = Auth0.Organization.lookup({ name: "acme" });
 * ```
 *
 * @resource
 * @product Organizations
 */
export const Organization = Resource<Organization>("Auth0.Organization");

type ObservedOrganization =
  | auth0.GetOrganizationResponseContent
  | auth0.GetOrganizationByNameResponseContent
  | auth0.CreateOrganizationResponseContent
  | auth0.UpdateOrganizationResponseContent
  | auth0.Organization;

const PAGE_SIZE = 50;

/**
 * An organization name is lowercase letters, digits, `-` and `_`, at most 50
 * characters. A generated physical name is lowercased and cut to 50; a `-`
 * at either end (left by the cut) is dropped.
 */
const toOrganizationName = (name: string): string =>
  name.replace(/-+/g, "-").replace(/^-+|-+$/g, "");

const toEnabledConnections = (
  connections: ReadonlyArray<auth0.OrganizationConnection>,
): OrganizationEnabledConnectionAttributes[] =>
  connections
    .filter((connection) => connection.connection_id !== undefined)
    .map((connection) => ({
      connectionId: connection.connection_id!,
      assignMembershipOnLogin: connection.assign_membership_on_login ?? false,
      showAsButton: connection.show_as_button ?? true,
      isSignupEnabled: connection.is_signup_enabled ?? false,
    }))
    .sort((a, b) =>
      a.connectionId < b.connectionId ? -1 : a.connectionId > b.connectionId ? 1 : 0,
    );

const toAttrs = (
  organization: ObservedOrganization,
  enabledConnections: ReadonlyArray<auth0.OrganizationConnection>,
): OrganizationAttributes => ({
  organizationId: organization.id!,
  name: organization.name ?? "",
  displayName: organization.display_name,
  metadata: userMetadata(organization.metadata, organizationMetadataKeys),
  enabledConnections: toEnabledConnections(enabledConnections),
});

/** Get an organization by its ID; `undefined` when missing. */
const getById = (organizationId: string) =>
  auth0
    .getOrganization({ id: organizationId })
    .pipe(Effect.catchTag("OrganizationNotFound", () => Effect.undefined));

/** Get an organization by its name; `undefined` when missing. */
const getByName = (name: string) =>
  auth0
    .getNameByName({ name })
    .pipe(Effect.catchTag("OrganizationNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of organizations.
const listOrganizations = auth0.getOrganizations.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((organizations) => Array.from(organizations) as auth0.Organization[]),
);

// Without `include_totals`, every page is a bare array of enabled connections.
const observeEnabledConnections = (organizationId: string) =>
  auth0.getEnabledConnections.items({ id: organizationId, per_page: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((connections) => Array.from(connections) as auth0.OrganizationConnection[]),
  );

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: OrganizationProps | undefined) {
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  if (typeof props?.name === "string") return props.name;
  return toOrganizationName(yield* createPhysicalName({ id, maxLength: 50, lowercase: true }));
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (organizationId: string | undefined, name: string) {
  if (organizationId !== undefined) {
    const byId = yield* getById(organizationId);
    if (byId !== undefined) return byId as ObservedOrganization;
  }
  return (yield* getByName(name)) as ObservedOrganization | undefined;
});

/** The branding in the Management API's field names. */
const toBranding = (branding: OrganizationBranding): auth0.OrganizationBranding => ({
  ...(branding.logoUrl !== undefined ? { logo_url: branding.logoUrl } : {}),
  ...(branding.colors !== undefined
    ? {
        colors: {
          primary: branding.colors.primary,
          page_background: branding.colors.pageBackground,
        },
      }
    : {}),
});

/**
 * The enabled connections the organization must have, or `undefined` when
 * the props leave them alone. Connections an earlier deploy enabled and the
 * props no longer list are disabled.
 */
const desiredEnabledConnections = (
  news: OrganizationProps,
  olds: OrganizationProps | undefined,
): OrganizationEnabledConnection[] | undefined =>
  news.enabledConnections !== undefined
    ? news.enabledConnections
    : olds?.enabledConnections !== undefined
      ? []
      : undefined;

/** An enabled connection's settings in the Management API's field names (unset ones left out). */
const toConnectionSettings = (connection: OrganizationEnabledConnection) => ({
  ...(connection.assignMembershipOnLogin !== undefined
    ? { assign_membership_on_login: connection.assignMembershipOnLogin }
    : {}),
  ...(connection.showAsButton !== undefined ? { show_as_button: connection.showAsButton } : {}),
  ...(connection.isSignupEnabled !== undefined
    ? { is_signup_enabled: connection.isSignupEnabled }
    : {}),
});

/** An observed enabled connection with Auth0's defaults for the settings it leaves out. */
const withDefaults = (connection: auth0.OrganizationConnection) => ({
  assign_membership_on_login: connection.assign_membership_on_login ?? false,
  show_as_button: connection.show_as_button ?? true,
  is_signup_enabled: connection.is_signup_enabled ?? false,
});

/** The observed metadata's string entries, Alchemy's markers included. */
const stringMetadata = (metadata: auth0.OrganizationMetadata | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadata ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

/**
 * The metadata to PATCH, or `undefined` when Auth0 already holds it: the
 * whole desired map. Auth0 replaces an organization's metadata as a whole on
 * PATCH and rejects `null` values (400 "Invalid request payload input",
 * observed 2026-12-11), so a removed key is simply left out.
 */
const metadataUpdate = (
  observed: auth0.OrganizationMetadata | undefined,
  desired: Record<string, string>,
): auth0.OrganizationMetadata | undefined => {
  const current = stringMetadata(observed);
  const removed = Object.keys(current).filter((key) => !(key in desired));
  const changed = Object.entries(desired).some(([key, value]) => current[key] !== value);
  if (!changed && removed.length === 0) return undefined;
  return desired;
};

export const OrganizationProvider = () =>
  Provider.succeed(Organization, {
    stables: ["organizationId"],
    // An organization references connections: delete it first.
    nuke: { dependsOn: ["Auth0.Connection"] },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place, the name included.
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const organization =
        "organizationId" in props
          ? yield* getById(props.organizationId)
          : yield* getByName(props.name);
      if (organization === undefined || organization.id === undefined) return undefined;
      return toAttrs(organization, yield* observeEnabledConnections(organization.id));
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const name = yield* identityOf(id, olds);
      const organization = yield* observe(output?.organizationId, output?.name ?? name);
      if (organization === undefined) return undefined;
      const attrs = toAttrs(organization, yield* observeEnabledConnections(organization.id!));
      return (yield* hasOwnMarkers(id, organization.metadata, organizationMetadataKeys))
        ? attrs
        : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      // `enabledConnections` is left empty: nuke only needs the ID to delete.
      return (yield* listOrganizations)
        .filter(
          (organization) =>
            organization.id !== undefined &&
            isAlchemyManaged(organization.metadata, organizationMetadataKeys),
        )
        .map((organization) => toAttrs(organization, []));
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const name = yield* identityOf(id, news);
      const metadata = yield* desiredMetadata(id, news.metadata, organizationMetadataKeys);
      const branding = news.branding !== undefined ? toBranding(news.branding) : undefined;
      const wantConnections = desiredEnabledConnections(news, olds);

      // Observe: by the ID in state (the name can change), else by the name.
      let organization: ObservedOrganization | undefined = yield* observe(
        output?.organizationId,
        name,
      );
      let observedConnections: auth0.OrganizationConnection[] | undefined;

      // Ensure: create with every setting, enabled connections included.
      // Names are unique in the tenant: a concurrent create answers 409,
      // observe the winner.
      if (organization === undefined) {
        const enabled = wantConnections ?? [];
        const created = yield* auth0
          .createOrganization({
            name,
            ...(news.displayName !== undefined ? { display_name: news.displayName } : {}),
            ...(branding !== undefined ? { branding } : {}),
            metadata,
            ...(enabled.length > 0
              ? {
                  enabled_connections: enabled.map((connection) => ({
                    connection_id: connection.connectionId,
                    ...toConnectionSettings(connection),
                  })),
                }
              : {}),
          })
          .pipe(
            Effect.map((made) => ({ organization: made as ObservedOrganization, fresh: true })),
            Effect.catchTag("Conflict", (conflict) =>
              getByName(name).pipe(
                Effect.flatMap((found) =>
                  found === undefined
                    ? Effect.fail(conflict)
                    : Effect.succeed({
                        organization: found as ObservedOrganization,
                        fresh: false,
                      }),
                ),
              ),
            ),
          );
        organization = created.organization;
        // A fresh organization holds the connections it was created with.
        if (created.fresh) {
          const answered = (created.organization as auth0.CreateOrganizationResponseContent)
            .enabled_connections;
          observedConnections =
            answered !== undefined
              ? (Array.from(answered) as auth0.OrganizationConnection[])
              : undefined;
        }
      }
      const organizationId = organization.id!;

      // Sync settings: PATCH only what differs from what Auth0 holds. The
      // name is updatable.
      const update: Omit<auth0.UpdateOrganizationRequest, "id"> = {};
      if (organization.name !== name) update.name = name;
      if (news.displayName !== undefined && organization.display_name !== news.displayName) {
        update.display_name = news.displayName;
      }
      if (branding !== undefined && !sameValue(organization.branding, branding)) {
        update.branding = branding;
      }
      const metadataChange = metadataUpdate(organization.metadata, metadata);
      if (metadataChange !== undefined) update.metadata = metadataChange;
      if (Object.keys(update).length > 0) {
        organization = yield* auth0.updateOrganization({ id: organizationId, ...update });
      }

      // Sync enabled connections against what the organization holds:
      // add the missing ones, update changed settings, remove the extra ones.
      observedConnections ??= yield* observeEnabledConnections(organizationId);
      let enabledConnections = observedConnections;
      if (wantConnections !== undefined) {
        const have = new Map(
          observedConnections
            .filter((connection) => connection.connection_id !== undefined)
            .map((connection) => [connection.connection_id!, connection]),
        );
        const want = new Set(wantConnections.map((connection) => connection.connectionId));
        const next: auth0.OrganizationConnection[] = [];
        for (const connection of wantConnections) {
          const settings = toConnectionSettings(connection);
          const current = have.get(connection.connectionId);
          if (current === undefined) {
            const added = yield* auth0.postEnabledConnections({
              id: organizationId,
              connection_id: connection.connectionId,
              ...settings,
            });
            next.push(added as auth0.OrganizationConnection);
          } else if (!sameValue(withDefaults(current), settings)) {
            const patched = yield* auth0.patchEnabledConnectionsByConnectionId({
              id: organizationId,
              connectionId: connection.connectionId,
              ...settings,
            });
            next.push(patched as auth0.OrganizationConnection);
          } else {
            next.push(current);
          }
        }
        for (const connectionId of have.keys()) {
          if (!want.has(connectionId)) {
            yield* auth0.deleteEnabledConnectionsByConnectionId({
              id: organizationId,
              connectionId,
            });
          }
        }
        enabledConnections = next;
      }
      return toAttrs(organization, enabledConnections);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 404 for an organization that is already gone. Deleting
      // it removes its members' memberships, not the users.
      yield* auth0
        .deleteOrganization({ id: output.organizationId })
        .pipe(Effect.catchTag("OrganizationNotFound", () => Effect.void));
    }),
  });
