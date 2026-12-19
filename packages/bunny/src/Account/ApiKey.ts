import * as core from "@distilled.cloud/bunny/core";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";

/** bunny.net created a scoped API key without returning its id or value. */
export class ApiKeyUnexpectedResponse extends Data.TaggedError("ApiKeyUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A permission a scoped API key can hold, as `GET /apikey/scoped/permissions`
 * lists them. The part before the dot is the resource type the permission
 * applies to.
 */
export type ApiKeyPermission =
  | "Billing.Read"
  | "AuditLog.Read"
  | `DnsZone.${"Create" | "Read" | "Update" | "Delete" | "Statistics" | "Logs"}`
  | `PullZone.${"Create" | "Read" | "Update" | "Delete" | "Purge" | "Statistics" | "Logs"}`
  | `StorageZone.${"Create" | "Read" | "Update" | "Delete" | "Statistics"}`
  | `LoadBalancer.${"Create" | "Read" | "Update" | "Delete" | "Statistics"}`
  | `Shield.${"Read" | "Update" | "Delete" | "Statistics" | "Logs"}`
  | `EdgeScript.${"Create" | "Read" | "Update" | "Delete" | "Statistics" | "Logs"}`
  | `VideoLibrary.${"Create" | "Read" | "Update" | "Delete" | "Statistics"}`
  | `MagicContainers.${"Create" | "Read" | "Update" | "Delete" | "Statistics" | "Logs"}`
  | `Database.${"Create" | "Read" | "Update" | "Delete" | "Statistics"}`;

/** A resource type a scoped API key's permissions can be limited within. */
export type ApiKeyResourceType =
  | "billing"
  | "auditlog"
  | "dnszone"
  | "pullzone"
  | "storagezone"
  | "loadbalancer"
  | "shield"
  | "edgescript"
  | "videolibrary"
  | "magiccontainers"
  | "database";

export interface ApiKeyProps {
  /**
   * Name of the key, unique on the account (compared trimmed and without
   * case). If omitted, a unique name is generated.
   *
   * Changing it replaces the key, which changes its value.
   */
  name?: string;
  /**
   * Description shown next to the key in the dashboard.
   *
   * Changing it replaces the key, which changes its value.
   */
  description?: string;
  /**
   * Permissions the key holds, e.g. `StorageZone.Read`. A permission applies
   * to the resources `resources` lists for its type.
   *
   * Changing it replaces the key, which changes its value.
   * @default []
   */
  permissions?: ApiKeyPermission[];
  /**
   * Resources the permissions apply to, by resource type: a list of resource
   * ids, or `["*"]` for every resource of the type. A type that `permissions`
   * names and this leaves out gets `["*"]`; an empty list denies the type.
   *
   * `Billing.Read`, `AuditLog.Read` and the `Create` permissions (other than
   * `VideoLibrary.Create`) only work with `["*"]`.
   *
   * Changing it replaces the key, which changes its value.
   * @default every resource of each type `permissions` names
   */
  resources?: Partial<Record<ApiKeyResourceType, Array<string | number>>>;
  /**
   * IPv4 or IPv6 addresses or CIDR blocks allowed to use the key, e.g.
   * `203.0.113.0/24`. Empty allows any address.
   *
   * Changing it replaces the key, which changes its value.
   * @default []
   */
  validIps?: string[];
  /**
   * UTC time after which the key stops working, as an ISO 8601 string in the
   * future. Omit for a key that never expires.
   *
   * Changing it replaces the key, which changes its value.
   */
  expiry?: string;
  /**
   * Skip the permission and resource checks, so the key stands in for the
   * account API key. `permissions` and `resources` must be empty. Only such
   * a key can itself manage scoped API keys.
   *
   * Changing it replaces the key, which changes its value.
   * @default false
   */
  globalAllow?: boolean;
}

export interface ApiKeyAttributes {
  /** Id of the scoped API key. */
  apiKeyId: string;
  /** Name of the key. */
  name: string;
  /** Description of the key. */
  description: string | undefined;
  /** Permissions the key holds, lowercased as bunny.net stores them (`storagezone.read`). */
  permissions: string[];
  /** Resource ids (or `*`) the permissions apply to, by lowercased resource type. */
  resources: Record<string, string[]>;
  /** Addresses and CIDR blocks allowed to use the key. Empty allows any. */
  validIps: string[];
  /** UTC time after which the key stops working. */
  expiry: string | undefined;
  /** Whether the key skips permission and resource checks. */
  globalAllow: boolean;
  /**
   * The key itself (`bnyscpd_…`), sent in the `AccessKey` header. bunny.net
   * returns it once, at creation, so Alchemy keeps it in state.
   */
  key: Redacted.Redacted<string>;
}

/**
 * What a binding adds to a key: the permissions a host needs for one bound
 * resource, and the resources they are limited to. The key holds the union
 * of its props and every binding.
 */
export interface ApiKeyBinding {
  /** Permissions the binding needs, e.g. `PullZone.Purge`. */
  permissions?: ApiKeyPermission[];
  /** Resources the permissions apply to, by resource type. */
  resources?: Partial<Record<ApiKeyResourceType, Array<string | number>>>;
}

export type ApiKey = Resource<
  "Bunny.Account.ApiKey",
  ApiKeyProps,
  ApiKeyAttributes,
  ApiKeyBinding,
  Providers
>;

/**
 * A bunny.net scoped API key: a credential limited to a list of permissions,
 * the resources they apply to, source addresses and an expiry. Use one to
 * give a program only the access it needs instead of the account API key.
 *
 * A permission (`StorageZone.Read`) only works on the resources listed for
 * its type (`storagezone`): ids, or `*` for all of them. Permissions that
 * create resources, `Billing.Read` and `AuditLog.Read` need `*`.
 *
 * bunny.net has no call that changes a key, and returns its value only when
 * it is created. Any prop change therefore replaces the key and its value,
 * and a key Alchemy didn't create can't be adopted without reissuing it.
 * Creating keys needs the account API key (or a `globalAllow` key).
 *
 * :::caution
 * Changing any prop replaces the key. The new key has a new value, and the
 * old one stops working when it is deleted: every program that holds it
 * needs the new value. With a `name` you chose, the old key is deleted
 * before the new one exists.
 * :::
 * @see https://docs.bunny.net/reference/createscopedapikeyendpoint_createscopedapikey
 *
 * ### Creating a scoped API key
 * **Example:** Read-only access to every storage zone
 * ```typescript
 * const reader = yield* Bunny.Account.ApiKey("Reader", {
 *   permissions: ["StorageZone.Read", "StorageZone.Statistics"],
 * });
 * ```
 *
 * **Example:** Access to one storage zone
 * ```typescript
 * const assets = yield* Bunny.Storage.StorageZone("Assets", {});
 * const key = yield* Bunny.Account.ApiKey("AssetsAdmin", {
 *   permissions: ["StorageZone.Read", "StorageZone.Update"],
 *   resources: { storagezone: [assets.storageZoneId] },
 * });
 * ```
 *
 * **Example:** Purge any pull zone, from one network, until a date
 * ```typescript
 * const purger = yield* Bunny.Account.ApiKey("Purger", {
 *   description: "CI cache purge",
 *   permissions: ["PullZone.Purge"],
 *   validIps: ["203.0.113.0/24"],
 *   expiry: "2030-01-01T00:00:00Z",
 * });
 * ```
 *
 * ### Using the key
 * **Example:** Return the key from a stack
 * ```typescript
 * const key = yield* Bunny.Account.ApiKey("Deployer", {
 *   permissions: ["PullZone.Read", "PullZone.Update"],
 * });
 * return { accessKey: key.key };
 * ```
 *
 * ### Standing in for the account key
 * **Example:** A key with full access
 * ```typescript
 * const admin = yield* Bunny.Account.ApiKey("Admin", { globalAllow: true });
 * ```
 *
 * @resource
 * @product Account
 */
export const ApiKey = Resource<ApiKey>("Bunny.Account.ApiKey");

/** Everything about a key except its id and value, in comparable form. */
type ApiKeyConfig = Omit<ApiKeyAttributes, "apiKeyId" | "key">;

const keyName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name.trim())
    : createPhysicalName({ id, lowercase: true, maxLength: 64, delimiter: "-" });

// bunny.net answers `2027-01-01T00:00:00`, in UTC with no zone.
const seconds = (time: string | undefined) =>
  time === undefined
    ? undefined
    : Math.floor(Date.parse(/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(time) ? time : `${time}Z`) / 1000);

const sortedEntries = (resources: Record<string, string[]>) =>
  Object.entries(resources)
    .filter(([, ids]) => ids.length > 0)
    .map(([type, ids]) => [type.toLowerCase(), [...ids].sort()] as const)
    .sort(([a], [b]) => a.localeCompare(b));

/** One string per configuration, equal exactly when bunny.net treats two as the same. */
const fingerprint = (config: ApiKeyConfig) =>
  JSON.stringify([
    config.name.trim().toLowerCase(),
    config.description ?? "",
    config.permissions.map((permission) => permission.toLowerCase()).sort(),
    sortedEntries(config.resources),
    [...config.validIps].sort(),
    seconds(config.expiry) ?? null,
    config.globalAllow,
  ]);

/** The grants of the props and of every binding, as one list. */
const grantsOf = (
  props: ApiKeyProps,
  bindings: ReadonlyArray<{ readonly data: ApiKeyBinding }>,
): ApiKeyBinding[] => [
  { permissions: props.permissions, resources: props.resources },
  ...bindings.map((binding) => binding.data),
];

/** Every granted permission once, in the case it was written in. */
const permissionsOf = (grants: ReadonlyArray<ApiKeyBinding>) => [
  ...new Map(
    grants
      .flatMap((grant) => grant.permissions ?? [])
      .map((permission) => [permission.toLowerCase(), permission] as const),
  ).values(),
];

const desiredOf = (
  name: string,
  props: ApiKeyProps,
  bindings: ReadonlyArray<{ readonly data: ApiKeyBinding }> = [],
): ApiKeyConfig => {
  const grants = grantsOf(props, bindings);
  const permissions = permissionsOf(grants).map((permission) => permission.toLowerCase());
  // The ids each grant names, per type; `*` anywhere covers the type.
  const named: Record<string, Set<string>> = {};
  for (const grant of grants) {
    for (const [type, ids] of Object.entries(grant.resources ?? {})) {
      const set = (named[type.toLowerCase()] ??= new Set());
      for (const id of ids ?? []) set.add(String(id));
    }
  }
  const resources: Record<string, string[]> = {};
  // A permission does nothing without an entry for its resource type.
  for (const permission of permissions) {
    const [type = ""] = permission.split(".");
    resources[type] = ["*"];
  }
  for (const [type, ids] of Object.entries(named)) {
    resources[type] = ids.has("*") ? ["*"] : [...ids];
  }
  return {
    name,
    description: props.description || undefined,
    permissions,
    resources,
    validIps: props.validIps ?? [],
    expiry: props.expiry,
    globalAllow: props.globalAllow ?? false,
  };
};

const observedOf = (key: core.GetScopedApiKeyResponse, name: string): ApiKeyConfig => ({
  name: key.Name ?? name,
  description: key.Description || undefined,
  permissions: [...(key.Permissions ?? [])],
  resources: Object.fromEntries(
    Object.entries(key.Resources ?? {}).map(([type, entries]) => [
      type,
      (entries ?? []).flatMap((entry) => (entry.Id ? [entry.Id] : [])),
    ]),
  ),
  validIps: [...(key.ValidIps ?? [])],
  expiry: key.Expiry ?? undefined,
  globalAllow: key.GlobalAllow ?? false,
});

/** The list and get calls never return a key's value. */
const UNKNOWN_KEY = Redacted.make("");

export const ApiKeyProvider = () =>
  Provider.effect(
    ApiKey,
    Effect.gen(function* () {
      const create = yield* core.createScopedApiKey;
      const get = yield* core.getScopedApiKey;
      const del = yield* core.deleteScopedApiKey;
      const list = yield* core.listScopedApiKeys;

      const getById = (id: string) =>
        get({ id }).pipe(Effect.catchTag("ScopedApiKeyNotFound", () => Effect.undefined));

      const sameName = (a: string | null | undefined, b: string) =>
        a?.trim().toLowerCase() === b.trim().toLowerCase();

      const findByName = (name: string) =>
        list.items({ page: 1, perPage: 1000 }).pipe(
          Stream.filter((key) => sameName(key.Name, name)),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      const remove = (id: string) =>
        del({ id }).pipe(Effect.catchTag("ScopedApiKeyNotFound", () => Effect.void));

      return {
        stables: ["apiKeyId", "key"],

        list: () =>
          list.items({ page: 1, perPage: 1000 }).pipe(
            Stream.filter((key) => looksAlchemyNamed(key.Name)),
            Stream.runCollect,
            Effect.map((keys) =>
              [...keys].flatMap((key) =>
                key.Id ? [{ ...observedOf(key, key.Id), apiKeyId: key.Id, key: UNKNOWN_KEY }] : [],
              ),
            ),
          ),

        // A key can't be changed: every difference is a replacement, and so
        // is a prop still unresolved at plan time (a resource id in
        // `resources` whose resource is being replaced). An explicit name is
        // unique, so the old key goes first.
        // A binding adds grants, so a changed binding replaces the key too.
        diff: Effect.fn(function* ({ id, news, newBindings, output }) {
          if (!output) return undefined;
          const deleteFirst = "name" in news && news.name !== undefined;
          if (!isResolved(news) || !isResolved(newBindings)) {
            return { action: "replace", deleteFirst } as const;
          }
          const name = yield* keyName(id, news.name);
          if (fingerprint(desiredOf(name, news, newBindings)) !== fingerprint(output)) {
            return { action: "replace", deleteFirst } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) {
            const key = yield* getById(output.apiKeyId);
            return key
              ? { ...observedOf(key, output.name), apiKeyId: output.apiKeyId, key: output.key }
              : undefined;
          }
          const name = yield* keyName(id, olds?.name);
          const found = yield* findByName(name);
          if (!found?.Id) return undefined;
          // No state means no value: reconcile reissues the key. One found
          // under a user-chosen name may be someone else's.
          const attrs = { ...observedOf(found, name), apiKeyId: found.Id, key: UNKNOWN_KEY };
          const ours = olds?.name === undefined || previous?.apiKeyId === found.Id;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, bindings }) {
          const name = yield* keyName(id, news.name);
          const desired = desiredOf(name, news, bindings);

          // Observe: the key state points at, else one holding the name.
          const byId = output ? yield* getById(output.apiKeyId) : undefined;
          const observed = byId ?? (yield* findByName(name));
          if (
            observed?.Id &&
            output &&
            observed.Id === output.apiKeyId &&
            reveal(output.key) !== "" &&
            fingerprint(observedOf(observed, name)) === fingerprint(desired)
          ) {
            return { ...observedOf(observed, name), apiKeyId: observed.Id, key: output.key };
          }

          // A key that differs can't be changed, and one whose value was
          // never stored (a crash after create, an adoption) is unusable:
          // delete it and issue a new one.
          if (observed?.Id) yield* remove(observed.Id);
          const created = yield* create({
            Name: name,
            Description: desired.description,
            Permissions: permissionsOf(grantsOf(news, bindings)),
            Resources: desired.resources,
            ValidIps: desired.validIps,
            Expiry: desired.expiry,
            GlobalAllow: desired.globalAllow,
          });
          if (!created.Id || !created.Key) {
            return yield* new ApiKeyUnexpectedResponse({
              message: `bunny.net created scoped API key "${name}" without an id or a value`,
            });
          }
          // Not read back: a failed read here would lose the only copy of the value.
          return { ...desired, apiKeyId: created.Id, key: created.Key };
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* remove(output.apiKeyId);
        }),
      };
    }),
  );
