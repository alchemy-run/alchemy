import * as shield from "@distilled.cloud/bunny/shield";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import {
  ACCESS_LIST_ACTIONS,
  ACCESS_LIST_TYPES,
  type AccessListAction,
  type AccessListType,
  nameOf,
  ShieldUnexpectedResponse,
} from "./internal.ts";

export type { AccessListAction, AccessListType } from "./internal.ts";

export interface AccessListProps {
  /**
   * Id of the Shield zone the access list belongs to.
   *
   * Changing it replaces the access list.
   */
  shieldZoneId: number;
  /**
   * Name of the access list, shown in the dashboard. If omitted, a unique
   * name is generated.
   */
  name?: string;
  /**
   * What the entries are: IP addresses (`ip`), CIDR ranges (`cidr`), AS
   * numbers (`asn`), ISO country codes (`country`), organization names
   * (`organization`) or JA4 TLS fingerprints (`ja4`).
   *
   * Changing it replaces the access list. The old list is deleted first,
   * because the Basic plan allows one list per zone.
   */
  type: AccessListType;
  /** The entries of the list, e.g. `["192.0.2.1", "192.0.2.7"]` for an `ip` list. */
  entries: string[];
  /** What Shield does with a request that matches an entry. */
  action: AccessListAction;
  /**
   * Whether the list is applied to requests.
   * @default true
   */
  enabled?: boolean;
}

export interface AccessListAttributes {
  /** Id of the Shield zone the access list belongs to. */
  shieldZoneId: number;
  /** Numeric id of the access list. */
  accessListId: number;
  /** Id of the list's configuration in the zone, which holds its action and switch. */
  configurationId: number;
  /** Name of the access list. */
  name: string;
  /** What the entries are. */
  type: AccessListType;
  /** Number of entries bunny.net counted in the list. */
  entryCount: number;
  /** What Shield does with a request that matches an entry. */
  action: AccessListAction;
  /** Whether the list is applied to requests. */
  enabled: boolean;
}

export type AccessList = Resource<
  "Bunny.Shield.AccessList",
  AccessListProps,
  AccessListAttributes,
  never,
  Providers
>;

/**
 * A custom access list on a bunny.net Shield zone: a set of IP addresses,
 * CIDR ranges, AS numbers, countries, organizations or JA4 fingerprints,
 * and what Shield does with a request from one of them.
 *
 * A list belongs to its Shield zone. The Basic plan allows one custom list
 * per zone, with 1000 entries; a second one fails the deploy with
 * `AccessListLimitReached`. The Advanced plan allows 5 lists with 5000
 * entries between them, the Business plan 10 with 15000. The lists bunny.net curates (VPNs, Tor exit
 * nodes, …) are switched on with the zone's `accessLists` prop instead.
 *
 * :::caution
 * Changing `shieldZoneId` or `type` replaces the list. A `type` change
 * deletes the old list before the new one is created, so its entries are not
 * enforced in between.
 * :::
 * @see https://bunny.net/docs/shield/access-lists
 *
 * ### Creating an access list
 * **Example:** Block two IP addresses
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const blocked = yield* Bunny.Shield.AccessList("Blocked", {
 *   shieldZoneId: shield.shieldZoneId,
 *   type: "ip",
 *   entries: ["192.0.2.1", "192.0.2.7"],
 *   action: "block",
 * });
 * ```
 *
 * **Example:** Let the office network past every Shield check
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const office = yield* Bunny.Shield.AccessList("Office", {
 *   shieldZoneId: shield.shieldZoneId,
 *   name: "office",
 *   type: "cidr",
 *   entries: ["203.0.113.0/24"],
 *   action: "bypass",
 * });
 * ```
 *
 * ### Staging a list
 * **Example:** Keep a list on the zone without applying it
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * const hosting = yield* Bunny.Shield.AccessList("Hosting", {
 *   shieldZoneId: shield.shieldZoneId,
 *   type: "asn",
 *   entries: ["64496", "64511"],
 *   action: "challenge",
 *   enabled: false,
 * });
 * ```
 *
 * @resource
 * @product Shield
 */
export const AccessList = Resource<AccessList>("Bunny.Shield.AccessList");

const listName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 64, delimiter: "-" });

export const AccessListProvider = () =>
  Provider.effect(
    AccessList,
    Effect.gen(function* () {
      const create = yield* shield.createCustomAccessList;
      const getContent = yield* shield.getCustomAccessList;
      const update = yield* shield.updateCustomAccessList;
      const configure = yield* shield.updateAccessListConfiguration;
      const del = yield* shield.deleteCustomAccessList;
      const listAll = yield* shield.getAccessLists;

      // The zone's list of lists holds the name, action and switch; a list
      // is found by the id in state, else by its name.
      const observe = (shieldZoneId: number, accessListId: number | undefined, name: string) =>
        listAll({ shieldZoneId }).pipe(
          Effect.map((lists) => {
            const custom = lists.customLists ?? [];
            return (
              custom.find((list) => list.listId === accessListId) ??
              custom.find((list) => list.name === name)
            );
          }),
          Effect.catchTag("ShieldZoneNotFound", () => Effect.undefined),
        );

      const toAttrs = Effect.fn(function* (shieldZoneId: number, list: shield.AccessListDetails) {
        const type = nameOf(ACCESS_LIST_TYPES, list.type);
        const action = nameOf(ACCESS_LIST_ACTIONS, list.action);
        if (!list.name || !type || !action || action === "none") {
          return yield* new ShieldUnexpectedResponse({
            message: `bunny.net answered access list ${list.listId} of Shield zone ${shieldZoneId} without its name, type or action`,
          });
        }
        return {
          shieldZoneId,
          accessListId: list.listId,
          configurationId: list.configurationId,
          name: list.name,
          type,
          entryCount: list.entryCount,
          action,
          enabled: list.isEnabled,
        } satisfies AccessListAttributes;
      });

      return {
        stables: ["shieldZoneId", "accessListId", "configurationId", "type"],

        // Access lists go away with their Shield zone, which goes away with
        // the pull zone `PullZone`'s list already enumerates.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (news.shieldZoneId !== output.shieldZoneId) return { action: "replace" } as const;
          if (news.type !== output.type) return { action: "replace", deleteFirst: true } as const;
          return undefined;
        }),

        // A list is owned through its Shield zone.
        read: Effect.fn(function* ({ id, olds, output }) {
          const shieldZoneId = output?.shieldZoneId ?? olds?.shieldZoneId;
          if (shieldZoneId === undefined) return undefined;
          const name = output?.name ?? (yield* listName(id, olds?.name));
          const list = yield* observe(shieldZoneId, output?.accessListId, name);
          return list ? yield* toAttrs(shieldZoneId, list) : undefined;
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const shieldZoneId = news.shieldZoneId;
          const name = yield* listName(id, news.name);
          const content = news.entries.join("\n");
          const prior = output?.shieldZoneId === shieldZoneId ? output : undefined;

          // Observe, then ensure. A new list starts disabled, so it is read
          // back and synced like one that already existed.
          const before = yield* observe(shieldZoneId, prior?.accessListId, prior?.name ?? name);
          if (!before) {
            yield* create({
              shieldZoneId,
              name,
              type: ACCESS_LIST_TYPES.indexOf(news.type),
              content,
            });
          }
          const observed = before ?? (yield* observe(shieldZoneId, undefined, name));
          if (!observed) {
            return yield* new ShieldUnexpectedResponse({
              message: `bunny.net created access list "${name}" in Shield zone ${shieldZoneId} but does not list it`,
            });
          }

          // Sync the name and entries against the list as it is now.
          const current = yield* getContent({ shieldZoneId, id: observed.listId });
          if (observed.name !== name || (current.data?.content ?? "") !== content) {
            yield* update({ shieldZoneId, id: observed.listId, name, content });
          }

          // Sync the action and switch, held by the list's configuration.
          const enabled = news.enabled ?? true;
          const action = ACCESS_LIST_ACTIONS.indexOf(news.action);
          if (observed.isEnabled !== enabled || observed.action !== action) {
            yield* configure({
              shieldZoneId,
              id: observed.configurationId,
              isEnabled: enabled,
              action,
            });
          }

          const final = yield* observe(shieldZoneId, observed.listId, name);
          if (!final) {
            return yield* new ShieldUnexpectedResponse({
              message: `Access list "${name}" of Shield zone ${shieldZoneId} disappeared while it was updated`,
            });
          }
          return yield* toAttrs(shieldZoneId, final);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ shieldZoneId: output.shieldZoneId, id: output.accessListId }).pipe(
            Effect.catchTag("AccessListNotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
