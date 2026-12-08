import * as serviceAccounts from "@distilled.cloud/daytona/v2/service_accounts";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import type { Providers } from "./Providers.ts";

export interface ServiceAccountProps {
  /** Organization the service account belongs to. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Service account name. If omitted, generated from stack, stage, and logical ID. Updated in place. */
  name?: string;
  /** Optional purpose description. Updated in place. */
  description?: string;
  /** Role identifiers assigned to the service account. Updated in place. */
  roles: string[];
}

export interface ServiceAccountAttributes {
  /** Service account ID. */
  serviceAccountId: string;
  /** Organization ID. */
  orgId: string;
  /** Service account name. */
  name: string;
  /** Description, if any. */
  description: string | undefined;
  /** Assigned role identifiers. */
  roles: string[];
  /** Effective organization permissions granted by the roles. */
  orgPermissions: string[];
  /** When the service account was created. */
  createdAt: string;
  /** When the service account was last updated. */
  updatedAt: string;
}

export type ServiceAccount = Resource<
  "Daytona.ServiceAccounts.ServiceAccount",
  ServiceAccountProps,
  ServiceAccountAttributes,
  never,
  Providers,
  ServiceAccountLookup
>;

/** Props for {@link ServiceAccount.lookup}: find a service account by ID. */
export interface ServiceAccountLookup {
  /** Service account ID. */
  id: string;
  /** Organization ID (defaults to credentials' organization). */
  orgId?: string;
}

/**
 * A Daytona non-human service account with assigned organization roles.
 * Assign it to projects with {@link ProjectServiceAccount} and mint scoped
 * keys for it with {@link ProjectApiKey}.
 *
 * Destroying archives the service account (`archiveServiceAccount`).
 *
 * ### Creating a Service Account
 * **Example:** A CI automation bot
 * ```typescript
 * export const CiBot = Daytona.ServiceAccount("CiBot", {
 *   name: "ci-bot",
 *   description: "Deploys ephemeral preview sandboxes in CI",
 *   roles: ["developer"],
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const ServiceAccount = declarable<ServiceAccount>()(
  Resource<ServiceAccount>("Daytona.ServiceAccounts.ServiceAccount"),
);

const toAttributes = (
  sa: serviceAccounts.OrganizationServiceAccount,
): ServiceAccountAttributes => ({
  serviceAccountId: sa.id,
  orgId: sa.org_id,
  name: sa.name,
  description: sa.description ?? undefined,
  roles: sa.roles,
  orgPermissions: sa.org_permissions,
  createdAt: sa.created_at,
  updatedAt: sa.updated_at,
});

const cpAuth = withControlPlaneAuth("Daytona.ServiceAccounts.ServiceAccount");

const getById = (orgId: string, serviceAccountId: string) =>
  cpAuth(
    serviceAccounts.getServiceAccount({ org_id: orgId, service_account_id: serviceAccountId }).pipe(
      Effect.map((sa) => (sa.archived_at ? undefined : sa)),
      Effect.catchTag("NotFound", () => Effect.undefined),
    ),
  );

const findByName = (orgId: string, name: string) =>
  cpAuth(
    serviceAccounts.listServiceAccounts.items({ org_id: orgId }).pipe(
      Stream.filter((sa) => !sa.archived_at && sa.name === name),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

const sorted = (items: ReadonlyArray<string>) => [...new Set(items)].sort();

export const ServiceAccountProvider = () =>
  Provider.effect(
    ServiceAccount,
    Effect.succeed({
      stables: ["serviceAccountId", "orgId", "createdAt"],
      list: Effect.fn(function* () {
        const orgId = yield* organizationIdFor(undefined);
        const all = yield* cpAuth(
          serviceAccounts.listServiceAccounts.items({ org_id: orgId }).pipe(Stream.runCollect),
        );
        return Array.from(all)
          .filter((sa) => !sa.archived_at)
          .map(toAttributes);
      }),
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: move with it.
        const props = news as ServiceAccountProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      lookup: Effect.fn(function* ({ id, orgId }) {
        const resolvedOrgId = orgId ?? (yield* organizationIdFor(undefined));
        const found = yield* getById(resolvedOrgId, id);
        return found === undefined ? undefined : toAttributes(found);
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const name = yield* resolveName(id, olds?.name, output?.name);
        const found =
          (output ? yield* getById(orgId, output.serviceAccountId) : undefined) ??
          (yield* findByName(orgId, name));
        if (found === undefined) return undefined;
        const attrs = toAttributes(found);
        const isSameId = output !== undefined && found.id === output.serviceAccountId;
        return (yield* isOwnedName(id, found.name, isSameId))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "serviceAccountId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output }) {
        const orgId = yield* organizationIdFor(news.organization);
        const name = yield* resolveName(id, news.name, output?.name);

        const ownedByName = yield* isOwnedName(id, name, false);
        let current =
          (output ? yield* getById(orgId, output.serviceAccountId) : undefined) ??
          (ownedByName ? yield* findByName(orgId, name) : undefined);
        if (current === undefined) {
          current = yield* cpAuth(
            serviceAccounts.createServiceAccount({
              org_id: orgId,
              name,
              description: news.description ?? null,
              roles: news.roles,
            }),
          );
        }

        const desiredDesc = news.description ?? null;
        const currentDesc = current.description ?? null;
        if (
          current.name !== name ||
          currentDesc !== desiredDesc ||
          !deepEqual(sorted(current.roles), sorted(news.roles))
        ) {
          current = yield* cpAuth(
            serviceAccounts.updateServiceAccount({
              org_id: orgId,
              service_account_id: current.id,
              name,
              description: desiredDesc,
              roles: news.roles,
            }),
          );
        }

        return toAttributes(current);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          serviceAccounts
            .archiveServiceAccount({
              org_id: output.orgId,
              service_account_id: output.serviceAccountId,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
