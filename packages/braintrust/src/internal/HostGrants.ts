import * as aclsApi from "@distilled.cloud/braintrust/acls";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export interface HostGrantsProps {
  /** The host's service account. */
  serviceAccountId: string;
}

export interface HostGrantsAttributes {
  serviceAccountId: string;
  /** The ACLs Alchemy granted the account, as sorted grant keys. */
  grants: string[];
}

/** One permission a binding needs on one object. */
export interface HostGrant {
  objectType: aclsApi.AclObjectType;
  objectId: string;
  permission: aclsApi.Permission;
  /** Limits the grant to objects of this type inside the object. */
  restrictObjectType?: aclsApi.AclObjectType;
}

export interface HostGrantsBinding {
  grants: HostGrant[];
}

/**
 * The ACLs a host's bindings grant its service account, as one set.
 *
 * Like GCP's `syncHostIam` for grants on other resources, it records the
 * grants the bindings ask for and revokes only recorded ones no binding asks
 * for any more, so an ACL added to the account outside Alchemy survives. A
 * grant already held is recorded rather than created again, so a deploy that
 * fails between two ACLs converges on the next one.
 */
export type HostGrants = Resource<
  "Braintrust.HostGrants",
  HostGrantsProps,
  HostGrantsAttributes,
  HostGrantsBinding,
  Providers
>;

export const HostGrants = Resource<HostGrants>("Braintrust.HostGrants");

const grantKey = (grant: {
  objectType: string;
  objectId: string;
  permission: string;
  restrictObjectType?: string;
}) => `${grant.objectType}:${grant.objectId}:${grant.permission}:${grant.restrictObjectType ?? ""}`;

/** The account's direct-permission ACLs (bindings never grant roles), by grant. */
const held = Effect.fn(function* (serviceAccountId: string) {
  const acls = yield* Stream.runCollect(aclsApi.listOrgAcls.items({ user_id: serviceAccountId }));
  const byKey = new Map<string, string>();
  for (const acl of acls) {
    if (acl.user_id !== serviceAccountId || !acl.permission || acl.role_id) continue;
    byKey.set(
      grantKey({
        objectType: acl.object_type,
        objectId: acl.object_id,
        permission: acl.permission,
        restrictObjectType: acl.restrict_object_type ?? undefined,
      }),
      acl.id,
    );
  }
  return byKey;
});

/** ACLs on a host's account that the deployer could not revoke. */
export class HostGrantsNotRevoked extends Data.TaggedError("HostGrantsNotRevoked")<{
  serviceAccountId: string;
  aclIds: string[];
}> {
  override get message() {
    return `Could not revoke ACLs ${this.aclIds.join(", ")} on service account ${this.serviceAccountId}: the deployer may lack delete access to them`;
  }
}

/** The ids of the held ACLs among these grant keys. */
const aclIdsOf = (observed: Map<string, string>, keys: ReadonlyArray<string>) =>
  keys.flatMap((key) => {
    const aclId = observed.get(key);
    return aclId ? [aclId] : [];
  });

const revoke = Effect.fn(function* (serviceAccountId: string, aclIds: ReadonlyArray<string>) {
  if (aclIds.length === 0) return;
  yield* Effect.forEach(
    aclIds,
    (aclId) =>
      aclsApi
        .deleteAcl({ acl_id: aclId })
        .pipe(Effect.catchTag("ResourceInaccessible", () => Effect.void)),
    { discard: true },
  );
  // Braintrust refuses a delete with the same error as one of an ACL that is
  // gone, so only a fresh list tells them apart.
  const remaining = new Set((yield* held(serviceAccountId)).values());
  const kept = aclIds.filter((aclId) => remaining.has(aclId));
  if (kept.length > 0) {
    return yield* new HostGrantsNotRevoked({ serviceAccountId, aclIds: kept });
  }
});

export const HostGrantsProvider = () =>
  Provider.effect(
    HostGrants,
    Effect.gen(function* () {
      return {
        stables: ["serviceAccountId"],
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (news.serviceAccountId !== olds.serviceAccountId) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const serviceAccountId = output?.serviceAccountId ?? olds?.serviceAccountId;
          if (!serviceAccountId) return undefined;
          const observed = yield* held(serviceAccountId);
          return {
            serviceAccountId,
            grants: (output?.grants ?? []).filter((key) => observed.has(key)),
          };
        }),
        reconcile: Effect.fn(function* ({ news, output, bindings }) {
          const { serviceAccountId } = news;
          const desired = new Map<string, HostGrant>();
          for (const binding of bindings) {
            for (const grant of binding.data.grants) desired.set(grantKey(grant), grant);
          }
          const observed = yield* held(serviceAccountId);
          yield* Effect.forEach(
            [...desired].filter(([key]) => !observed.has(key)),
            ([, grant]) =>
              aclsApi.createAcl({
                object_type: grant.objectType,
                object_id: grant.objectId,
                user_id: serviceAccountId,
                permission: grant.permission,
                restrict_object_type: grant.restrictObjectType,
              }),
            { concurrency: 4, discard: true },
          );
          const stale = (output?.grants ?? []).filter((key) => !desired.has(key));
          yield* revoke(serviceAccountId, aclIdsOf(observed, stale));
          return { serviceAccountId, grants: [...desired.keys()].sort() };
        }),
        delete: Effect.fn(function* ({ output }) {
          const observed = yield* held(output.serviceAccountId);
          yield* revoke(output.serviceAccountId, aclIdsOf(observed, output.grants));
        }),
      };
    }),
  );
