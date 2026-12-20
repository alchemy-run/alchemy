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
  /** The ACLs these grants created on the account, by grant key. */
  acls: Record<string, string>;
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
 * Every reconcile creates the ACLs a binding asks for and revokes the ones
 * it created that no binding asks for any more; an ACL on the account that
 * it didn't create is left alone. A deploy that fails between two ACLs
 * converges on the next one. The account is its own resource, so a failed
 * grant never loses it.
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
        read: Effect.fn(function* ({ output }) {
          if (!output) return undefined;
          const observed = new Set((yield* held(output.serviceAccountId)).values());
          const acls = Object.fromEntries(
            Object.entries(output.acls).filter(([, aclId]) => observed.has(aclId)),
          );
          return { serviceAccountId: output.serviceAccountId, acls };
        }),
        reconcile: Effect.fn(function* ({ news, output, bindings }) {
          const { serviceAccountId } = news;
          const desired = new Map<string, HostGrant>();
          for (const binding of bindings) {
            for (const grant of binding.data.grants) desired.set(grantKey(grant), grant);
          }
          const observed = yield* held(serviceAccountId);
          const created =
            output?.serviceAccountId === serviceAccountId
              ? output.acls
              : ({} as Record<string, string>);
          const acls: Record<string, string> = {};
          for (const [key, grant] of desired) {
            const aclId = observed.get(key);
            if (aclId !== undefined) {
              // Ours only if we created it.
              if (created[key] === aclId) acls[key] = aclId;
              continue;
            }
            const acl = yield* aclsApi.createAcl({
              object_type: grant.objectType,
              object_id: grant.objectId,
              user_id: serviceAccountId,
              permission: grant.permission,
              restrict_object_type: grant.restrictObjectType,
            });
            acls[key] = acl.id;
          }
          const observedIds = new Set(observed.values());
          yield* revoke(
            serviceAccountId,
            Object.entries(created)
              .filter(([key, aclId]) => !desired.has(key) && observedIds.has(aclId))
              .map(([, aclId]) => aclId),
          );
          return { serviceAccountId, acls };
        }),
        delete: Effect.fn(function* ({ output }) {
          const observed = new Set((yield* held(output.serviceAccountId)).values());
          yield* revoke(
            output.serviceAccountId,
            Object.values(output.acls).filter((aclId) => observed.has(aclId)),
          );
        }),
      };
    }),
  );
