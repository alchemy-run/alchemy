import * as core from "@distilled.cloud/bunny/core";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";

/** bunny.net answered a load balancer, origin group or origin without its id or name. */
export class LoadBalancerUnexpectedResponse extends Data.TaggedError(
  "LoadBalancerUnexpectedResponse",
)<{
  readonly message: string;
}> {}

/** How a client is kept on the origin that first served it. */
export type LoadBalancerStickySession = "off" | "cookie";

/** How a load balancer picks between origin groups of the same priority. */
export type OriginGroupBalancing = "weighted-random" | "round-robin" | "geolocation" | "latency";

export interface LoadBalancerProps {
  /**
   * Name of the load balancer, unique on the account. If omitted, a unique
   * name is generated.
   *
   * Changing it replaces the load balancer, with its origin groups and
   * origins.
   */
  name?: string;
  /**
   * Keep a client on the origin that first served it: `cookie` sets a
   * cookie naming the origin, `off` picks an origin for every request.
   * @default "off"
   */
  stickySession?: LoadBalancerStickySession;
  /**
   * How to pick between origin groups of the same priority: `round-robin`,
   * `weighted-random` (by each group's `weight`), `geolocation` (the group
   * nearest the client, by each group's `latitude` and `longitude`) or
   * `latency` (the group with the lowest average latency).
   * @default "round-robin"
   */
  originGroupBalancing?: OriginGroupBalancing;
}

export interface LoadBalancerAttributes {
  /** Numeric id of the load balancer. */
  loadBalancerId: number;
  /** Name of the load balancer. */
  name: string;
  /** How a client is kept on the origin that first served it. */
  stickySession: LoadBalancerStickySession;
  /** How the load balancer picks between origin groups of the same priority. */
  originGroupBalancing: OriginGroupBalancing;
}

/**
 * Props for {@link LoadBalancer.lookup}: find a load balancer this stack
 * doesn't manage by its name.
 */
export interface LoadBalancerLookup {
  /** Name of the load balancer. */
  name: string;
}

export type LoadBalancer = Resource<
  "Bunny.LoadBalancing.LoadBalancer",
  LoadBalancerProps,
  LoadBalancerAttributes,
  never,
  Providers,
  LoadBalancerLookup
>;

/**
 * A bunny.net CDN Load Balancer: a set of origin groups, each holding
 * origins, that a pull zone sends its cache misses to. Groups are tried in
 * priority order, so a backup group only serves when every origin ahead of
 * it is down; groups of equal priority, and the origins inside a group,
 * share traffic by the balancing method you pick.
 *
 * Add groups with {@link OriginGroup} and origins with {@link Origin}. A
 * load balancer costs $9.50 a month, prorated from the moment it exists,
 * with 50 million origin requests included.
 *
 * bunny.net has no tags or labels. Alchemy recognises a load balancer as its
 * own by the generated name; one found under a `name` you chose, with no
 * prior state, is treated as someone else's until you deploy with `--adopt`.
 *
 * :::caution
 * Changing `name` replaces the load balancer, and its origin groups and
 * origins are replaced with it. With a `name` you chose, the old load
 * balancer is deleted before the new one is created.
 * :::
 * @see https://bunny.net/docs/cdn/load-balancer/index
 *
 * ### Creating a load balancer
 * **Example:** Two origins sharing traffic
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Api", {});
 * const group = yield* Bunny.LoadBalancing.OriginGroup("Primary", {
 *   loadBalancerId: lb.loadBalancerId,
 * });
 * const frankfurt = yield* Bunny.LoadBalancing.Origin("Frankfurt", {
 *   loadBalancerId: lb.loadBalancerId,
 *   originGroupId: group.originGroupId,
 *   url: "https://fra.api.example.com",
 * });
 * const newYork = yield* Bunny.LoadBalancing.Origin("NewYork", {
 *   loadBalancerId: lb.loadBalancerId,
 *   originGroupId: group.originGroupId,
 *   url: "https://nyc.api.example.com",
 * });
 * ```
 *
 * ### Routing
 * **Example:** Sticky sessions and the nearest origin group
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Api", {
 *   stickySession: "cookie",
 *   originGroupBalancing: "geolocation",
 * });
 * ```
 *
 * ### Looking up an existing load balancer
 * `LoadBalancer.lookup` references a load balancer Alchemy doesn't manage.
 * It is read during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Add an origin group to a load balancer made in the dashboard
 * ```typescript
 * const shared = Bunny.LoadBalancing.LoadBalancer.lookup({ name: "shared-api" });
 * const group = yield* Bunny.LoadBalancing.OriginGroup("Backup", {
 *   loadBalancerId: shared.loadBalancerId,
 *   priority: 200,
 * });
 * ```
 *
 * @resource
 * @product Load Balancer
 */
export const LoadBalancer = Resource<LoadBalancer>("Bunny.LoadBalancing.LoadBalancer");

const STICKY: ReadonlyArray<LoadBalancerStickySession> = ["off", "cookie"];
const BALANCING: ReadonlyArray<OriginGroupBalancing> = [
  "weighted-random",
  "round-robin",
  "geolocation",
  "latency",
];

const balancerName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 64, delimiter: "-" });

export const LoadBalancerProvider = () =>
  Provider.effect(
    LoadBalancer,
    Effect.gen(function* () {
      const create = yield* core.createLoadBalancer;
      const get = yield* core.getLoadBalancer;
      const update = yield* core.updateLoadBalancer;
      const del = yield* core.deleteLoadBalancer;
      const list = yield* core.listLoadBalancers;

      const toAttrs = Effect.fn(function* (lb: core.LoadBalancerProfileModel) {
        if (lb.LoadBalancerId === undefined || !lb.Name) {
          return yield* new LoadBalancerUnexpectedResponse({
            message: `bunny.net load balancer "${lb.Name ?? lb.LoadBalancerId}" is missing its id or name`,
          });
        }
        return {
          loadBalancerId: lb.LoadBalancerId,
          name: lb.Name,
          stickySession: STICKY[lb.StickySessionType ?? 0] ?? "off",
          originGroupBalancing: BALANCING[lb.OriginGroupLoadBalancingMethod ?? 1] ?? "round-robin",
        } satisfies LoadBalancerAttributes;
      });

      // The list has no paging metadata; an account holds a handful of these.
      const listAll = list({ page: 1, count: 1000 });

      const observe = Effect.fn(function* (loadBalancerId: number | undefined, name: string) {
        if (loadBalancerId !== undefined) {
          const lb = yield* get({ loadBalancerId }).pipe(
            Effect.catchTag("LoadBalancerNotFound", () => Effect.undefined),
          );
          if (lb) return lb;
        }
        const all = yield* listAll;
        return all.find((lb) => lb.Name === name);
      });

      return {
        stables: ["loadBalancerId", "name"],

        list: Effect.fn(function* () {
          const all = yield* listAll;
          return yield* Effect.forEach(
            all.filter((lb) => looksAlchemyNamed(lb.Name)),
            toAttrs,
          );
        }),

        diff: Effect.fn(function* ({ id, news, output }) {
          if (!isResolved(news) || !output) return undefined;
          const name = yield* balancerName(id, news.name);
          // A name is unique on the account, so an explicit one frees up first.
          if (name !== output.name) {
            return { action: "replace", deleteFirst: news.name !== undefined } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output, previous }) {
          const name = output?.name ?? (yield* balancerName(id, olds?.name));
          const lb = yield* observe(output?.loadBalancerId, name);
          if (!lb) return undefined;
          const attrs = yield* toAttrs(lb);
          // bunny.net has no tags: a load balancer found under an explicit,
          // user-chosen name without prior state may belong to someone else.
          const ours =
            output !== undefined ||
            olds?.name === undefined ||
            previous?.loadBalancerId === attrs.loadBalancerId;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const name = output?.name ?? (yield* balancerName(id, news.name));
          const desired = {
            stickySession: news.stickySession ?? "off",
            originGroupBalancing: news.originGroupBalancing ?? "round-robin",
          };
          const settings = {
            StickySessionType: STICKY.indexOf(desired.stickySession),
            OriginGroupLoadBalancingMethod: BALANCING.indexOf(desired.originGroupBalancing),
          };

          // Observe, then ensure. `LoadBalancerNameTaken` after a miss is a
          // race with a peer reconcile; read it back.
          const observed = yield* observe(output?.loadBalancerId, name);
          const lb =
            observed ??
            (yield* create({ Name: name, ...settings }).pipe(
              Effect.catchTag("LoadBalancerNameTaken", () => observe(undefined, name)),
            ));
          if (lb?.LoadBalancerId === undefined) {
            return yield* new LoadBalancerUnexpectedResponse({
              message: `bunny.net load balancer "${name}" is taken, but this account can't see it`,
            });
          }

          // Sync the settings against what the load balancer has now.
          const current = yield* toAttrs(lb);
          if (
            current.stickySession === desired.stickySession &&
            current.originGroupBalancing === desired.originGroupBalancing
          ) {
            return current;
          }
          const updated = yield* update({ loadBalancerId: lb.LoadBalancerId, ...settings });
          return yield* toAttrs(updated);
        }),

        // Deleting a load balancer deletes its origin groups and origins.
        delete: Effect.fn(function* ({ output }) {
          yield* del({ loadBalancerId: output.loadBalancerId }).pipe(
            Effect.catchTag("LoadBalancerNotFound", () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ name }) {
          const lb = yield* observe(undefined, name);
          return lb ? yield* toAttrs(lb) : undefined;
        }),
      };
    }),
  );
