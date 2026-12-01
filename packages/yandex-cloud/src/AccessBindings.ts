import * as serviceAccount from "@distilled.cloud/yandex-cloud/iam_service_account";
import * as folder from "@distilled.cloud/yandex-cloud/resourcemanager_folder";
import * as functions from "@distilled.cloud/yandex-cloud/serverless_functions_function";
import * as storage from "@distilled.cloud/yandex-cloud/storage_bucket";
import * as ydb from "@distilled.cloud/yandex-cloud/ydb_database";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { waitOperation } from "./Operation.ts";

/**
 * A resource Yandex Cloud IAM roles are assigned on: every service exposes
 * `listAccessBindings` / `updateAccessBindings` for its resources, keyed by
 * the resource's id (a bucket's `id`, not its name). A YDB database's are
 * gRPC only, so they need the HTTP/2 transport `providers()` provides.
 */
export type AccessBindingResource =
  | { readonly type: "resource-manager.folder"; readonly id: string }
  | { readonly type: "iam.serviceAccount"; readonly id: string }
  | { readonly type: "serverless.function"; readonly id: string }
  | { readonly type: "storage.bucket"; readonly id: string }
  | { readonly type: "ydb.database"; readonly id: string };

/**
 * One role on one resource for a subject: what a capability grants a
 * host's service account, e.g. `storage.uploader` on one bucket.
 */
export interface AccessGrant {
  /** The role, e.g. `storage.uploader` or `functions.functionInvoker`. */
  readonly roleId: string;
  /** The resource the role is assigned on. */
  readonly resource: AccessBindingResource;
}

/** The subject of a grant: a service account, a user, or a system group. */
export interface AccessSubject {
  readonly type: "serviceAccount" | "userAccount" | "group" | "system";
  readonly id: string;
}

/** A stable identity for a grant, for diffing desired against applied grants. */
export const grantKey = (grant: AccessGrant) =>
  `${grant.resource.type}/${grant.resource.id}/${grant.roleId}`;

/** Deduplicate and sort grants, so a record of them is stable. */
export const normalizeGrants = (grants: ReadonlyArray<AccessGrant>): AccessGrant[] =>
  Array.from(new Map(grants.map((grant) => [grantKey(grant), grant])).values()).sort((a, b) =>
    grantKey(a).localeCompare(grantKey(b)),
  );

type Binding = {
  readonly roleId?: string | undefined;
  readonly subject?: { readonly id?: string | undefined; readonly type?: string | undefined };
};

type Delta = {
  action: "ADD" | "REMOVE";
  accessBinding: { roleId: string; subject: { id: string; type: string } };
};

/** Each resource type's own access binding operations. */
const operationsOf = (resource: AccessBindingResource) => {
  const resourceId = resource.id;
  switch (resource.type) {
    case "resource-manager.folder":
      return {
        list: folder.listAccessBindings.items({ resourceId }),
        update: (accessBindingDeltas: Delta[]) =>
          folder.updateAccessBindings({ resourceId, accessBindingDeltas }),
      };
    case "iam.serviceAccount":
      return {
        list: serviceAccount.listAccessBindings.items({ resourceId }),
        update: (accessBindingDeltas: Delta[]) =>
          serviceAccount.updateAccessBindings({ resourceId, accessBindingDeltas }),
      };
    case "serverless.function":
      return {
        list: functions.listAccessBindings.items({ resourceId }),
        update: (accessBindingDeltas: Delta[]) =>
          functions.updateAccessBindings({ resourceId, accessBindingDeltas }),
      };
    case "storage.bucket":
      return {
        list: storage.listAccessBindings.items({ resourceId }),
        update: (accessBindingDeltas: Delta[]) =>
          storage.updateAccessBindings({ resourceId, accessBindingDeltas }),
      };
    case "ydb.database":
      return {
        list: ydb.listAccessBindings.items({ resourceId }),
        update: (accessBindingDeltas: Delta[]) =>
          ydb.updateAccessBindings({ resourceId, accessBindingDeltas }),
      };
  }
};

const holds = (bindings: ReadonlyArray<Binding>, roleId: string, subject: AccessSubject) =>
  bindings.some(
    (binding) =>
      binding.roleId === roleId &&
      binding.subject?.type === subject.type &&
      binding.subject.id === subject.id,
  );

/** Every item of a paginated stream. */
const collect = <A, E, R>(items: Stream.Stream<A, E, R>) =>
  Stream.runCollect(items).pipe(Effect.map((chunk): A[] => Array.from(chunk)));

/** The access bindings on a resource, across pages. */
export const listAccessBindings = (resource: AccessBindingResource) =>
  collect(operationsOf(resource).list);

/**
 * Converge one resource's roles for `subject`: add the roles in `add` it
 * does not hold yet and remove the ones in `remove` it does hold, in one
 * `updateAccessBindings` call. Observes the resource's bindings first, so
 * an unchanged grant makes no call.
 */
export const updateResourceGrants = Effect.fn("YandexCloud.updateResourceGrants")(function* (
  resource: AccessBindingResource,
  subject: AccessSubject,
  change: { readonly add: ReadonlyArray<string>; readonly remove: ReadonlyArray<string> },
) {
  const operations = operationsOf(resource);
  const observed = yield* collect(operations.list);
  const accessBinding = (roleId: string) => ({
    roleId,
    subject: { id: subject.id, type: subject.type },
  });
  const deltas: Delta[] = [
    ...change.add
      .filter((roleId) => !holds(observed, roleId, subject))
      .map((roleId) => ({ action: "ADD" as const, accessBinding: accessBinding(roleId) })),
    ...change.remove
      .filter((roleId) => holds(observed, roleId, subject))
      .map((roleId) => ({ action: "REMOVE" as const, accessBinding: accessBinding(roleId) })),
  ];
  if (deltas.length === 0) return;
  yield* waitOperation(yield* operations.update(deltas), { timeout: "2 minutes" });
});

/**
 * Converge `subject`'s grants from `previous` (what was applied before) to
 * `desired`, resource by resource. A grant on a resource that no longer
 * exists is already gone.
 */
export const syncGrants = Effect.fn("YandexCloud.syncGrants")(function* (options: {
  readonly subject: AccessSubject;
  readonly desired: ReadonlyArray<AccessGrant>;
  readonly previous: ReadonlyArray<AccessGrant>;
}) {
  const desiredKeys = new Set(options.desired.map(grantKey));
  const stale = options.previous.filter((grant) => !desiredKeys.has(grantKey(grant)));
  const byResource = new Map<
    string,
    { resource: AccessBindingResource; add: string[]; remove: string[] }
  >();
  const entry = (resource: AccessBindingResource) => {
    const key = `${resource.type}/${resource.id}`;
    let found = byResource.get(key);
    if (found === undefined) {
      found = { resource, add: [], remove: [] };
      byResource.set(key, found);
    }
    return found;
  };
  for (const grant of options.desired) entry(grant.resource).add.push(grant.roleId);
  for (const grant of stale) entry(grant.resource).remove.push(grant.roleId);
  for (const { resource, add, remove } of byResource.values()) {
    yield* updateResourceGrants(resource, options.subject, { add, remove }).pipe(
      // Removing a role from a resource that is already gone is done.
      Effect.catchTag("NotFound", (error) => (add.length === 0 ? Effect.void : Effect.fail(error))),
    );
  }
});
