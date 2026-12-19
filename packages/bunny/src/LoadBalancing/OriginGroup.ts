import * as core from "@distilled.cloud/bunny/core";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { LoadBalancerUnexpectedResponse } from "./LoadBalancer.ts";

/** How an origin group picks between its origins. */
export type OriginBalancing = "round-robin" | "weighted-random" | "least-connections" | "latency";

export interface OriginGroupProps {
  /**
   * Id of the load balancer the group belongs to.
   *
   * Changing it replaces the group, with its origins.
   */
  loadBalancerId: number;
  /**
   * Name of the group, unique within the load balancer, up to 100
   * characters. If omitted, a unique name is generated.
   *
   * Changing it replaces the group, with its origins.
   */
  name?: string;
  /**
   * Whether the group receives traffic. A disabled group gets none, not
   * even failover traffic.
   * @default true
   */
  enabled?: boolean;
  /**
   * Failover order: groups with the lowest priority are tried first, and a
   * higher one only serves when every origin ahead of it is down.
   * @default 100
   */
  priority?: number;
  /**
   * Share of traffic among groups of the same priority, 1 to 255, when the
   * load balancer's `originGroupBalancing` is `weighted-random`.
   * @default 100
   */
  weight?: number;
  /**
   * How the group picks between its origins: `round-robin`,
   * `weighted-random` (by each origin's `weight`), `least-connections` or
   * `latency`.
   * @default "round-robin"
   */
  originBalancing?: OriginBalancing;
  /**
   * Latitude of the group's location, used when the load balancer's
   * `originGroupBalancing` is `geolocation`.
   * @default 0
   */
  latitude?: number;
  /**
   * Longitude of the group's location, used when the load balancer's
   * `originGroupBalancing` is `geolocation`.
   * @default 0
   */
  longitude?: number;
  /**
   * Path bunny.net requests on each origin to check its health, e.g.
   * `/health`. Setting it turns active health checks on; without it they
   * are off.
   */
  healthCheckPath?: string;
}

export interface OriginGroupAttributes {
  /** Numeric id of the origin group. */
  originGroupId: number;
  /** Id of the load balancer the group belongs to. */
  loadBalancerId: number;
  /** Name of the group. */
  name: string;
  /** Whether the group receives traffic. */
  enabled: boolean;
  /** Failover order of the group; lower is tried first. */
  priority: number;
  /** Share of traffic among groups of the same priority. */
  weight: number;
  /** How the group picks between its origins. */
  originBalancing: OriginBalancing;
  /** Latitude of the group's location. */
  latitude: number;
  /** Longitude of the group's location. */
  longitude: number;
  /** Path of the active health check, when one is on. */
  healthCheckPath: string | undefined;
}

export type OriginGroup = Resource<
  "Bunny.LoadBalancing.OriginGroup",
  OriginGroupProps,
  OriginGroupAttributes,
  never,
  Providers
>;

/**
 * An origin group of a bunny.net load balancer: a set of origins that share
 * traffic, with a priority for failover and an optional location for
 * geographic routing. A load balancer holds up to 10 groups.
 *
 * A group belongs to its load balancer and is deleted with it.
 *
 * :::caution
 * Changing `loadBalancerId` or `name` replaces the group, and its origins
 * are replaced with it. With a `name` you chose, the old group is deleted
 * before the new one is created.
 * :::
 * @see https://bunny.net/docs/cdn/load-balancer/origins
 *
 * ### Creating an origin group
 * **Example:** A group with the defaults
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Api", {});
 * const group = yield* Bunny.LoadBalancing.OriginGroup("Primary", {
 *   loadBalancerId: lb.loadBalancerId,
 * });
 * ```
 *
 * ### Failover
 * **Example:** A backup group that serves only when the primary is down
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Api", {});
 * const primary = yield* Bunny.LoadBalancing.OriginGroup("Primary", {
 *   loadBalancerId: lb.loadBalancerId,
 *   priority: 1,
 *   healthCheckPath: "/health",
 * });
 * const backup = yield* Bunny.LoadBalancing.OriginGroup("Backup", {
 *   loadBalancerId: lb.loadBalancerId,
 *   priority: 2,
 * });
 * ```
 *
 * ### Geographic routing
 * **Example:** Send each client to the nearest group
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Api", {
 *   originGroupBalancing: "geolocation",
 * });
 * const europe = yield* Bunny.LoadBalancing.OriginGroup("Europe", {
 *   loadBalancerId: lb.loadBalancerId,
 *   latitude: 50.11,
 *   longitude: 8.68,
 *   originBalancing: "least-connections",
 * });
 * const america = yield* Bunny.LoadBalancing.OriginGroup("America", {
 *   loadBalancerId: lb.loadBalancerId,
 *   latitude: 40.71,
 *   longitude: -74.01,
 * });
 * ```
 *
 * @resource
 * @product Load Balancer
 */
export const OriginGroup = Resource<OriginGroup>("Bunny.LoadBalancing.OriginGroup");

const BALANCING: ReadonlyArray<OriginBalancing> = [
  "round-robin",
  "weighted-random",
  "least-connections",
  "latency",
];

const groupName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 100, delimiter: "-" });

type Settings = Omit<OriginGroupAttributes, "originGroupId" | "loadBalancerId" | "name">;

export const OriginGroupProvider = () =>
  Provider.effect(
    OriginGroup,
    Effect.gen(function* () {
      const getBalancer = yield* core.getLoadBalancer;
      const add = yield* core.addLoadBalancerOriginGroup;
      const update = yield* core.updateLoadBalancerOriginGroup;
      const del = yield* core.deleteLoadBalancerOriginGroup;

      const toAttrs = Effect.fn(function* (
        loadBalancerId: number,
        group: core.LoadBalancerOriginGroupModel,
      ) {
        if (group.Id === undefined || !group.Name) {
          return yield* new LoadBalancerUnexpectedResponse({
            message: `bunny.net origin group "${group.Name ?? group.Id}" of load balancer ${loadBalancerId} is missing its id or name`,
          });
        }
        return {
          originGroupId: group.Id,
          loadBalancerId,
          name: group.Name,
          enabled: group.Enabled ?? true,
          priority: group.Priority ?? 100,
          weight: group.Weight ?? 100,
          originBalancing: BALANCING[group.OriginLoadBalancingMethod ?? 0] ?? "round-robin",
          latitude: group.Latitude ?? 0,
          longitude: group.Longitude ?? 0,
          healthCheckPath: group.HealthCheckSettings?.Enabled
            ? (group.HealthCheckSettings.Path ?? "/")
            : undefined,
        } satisfies OriginGroupAttributes;
      });

      // There is no call that reads one group: find it in its load balancer,
      // by id when state has one, else by its name (unique per load balancer).
      const observe = Effect.fn(function* (
        loadBalancerId: number,
        groupId: number | undefined,
        name: string,
      ) {
        const lb = yield* getBalancer({ loadBalancerId }).pipe(
          Effect.catchTag("LoadBalancerNotFound", () => Effect.undefined),
        );
        const groups = lb?.OriginGroups ?? [];
        return (
          groups.find((group) => groupId !== undefined && group.Id === groupId) ??
          groups.find((group) => group.Name === name)
        );
      });

      return {
        stables: ["originGroupId", "loadBalancerId", "name"],

        // Owned through the load balancer, whose delete removes its groups.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ id, news, output }) {
          if (!output) return undefined;
          // A name is unique in the load balancer, so an explicit one frees up first.
          const deleteFirst = "name" in news && news.name !== undefined;
          // A group can't move. `loadBalancerId` is stable on its load
          // balancer, so it is only unresolved when that is being replaced;
          // check it before the whole-props bailout below.
          if (
            !("loadBalancerId" in news) ||
            !isResolved(news.loadBalancerId) ||
            news.loadBalancerId !== output.loadBalancerId
          ) {
            return { action: "replace", deleteFirst } as const;
          }
          if (!isResolved(news.name)) return undefined;
          const name = yield* groupName(id, news.name);
          if (name !== output.name) return { action: "replace", deleteFirst } as const;
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const loadBalancerId = output?.loadBalancerId ?? olds?.loadBalancerId;
          if (loadBalancerId === undefined) return undefined;
          const name = output?.name ?? (yield* groupName(id, olds?.name));
          const group = yield* observe(loadBalancerId, output?.originGroupId, name);
          return group ? yield* toAttrs(loadBalancerId, group) : undefined;
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const loadBalancerId = news.loadBalancerId;
          const name = yield* groupName(id, news.name);
          const desired: Settings = {
            enabled: news.enabled ?? true,
            priority: news.priority ?? 100,
            weight: news.weight ?? 100,
            originBalancing: news.originBalancing ?? "round-robin",
            latitude: news.latitude ?? 0,
            longitude: news.longitude ?? 0,
            healthCheckPath: news.healthCheckPath,
          };
          const settings = {
            Enabled: desired.enabled,
            Priority: desired.priority,
            Weight: desired.weight,
            OriginLoadBalancingMethod: BALANCING.indexOf(desired.originBalancing),
            Latitude: desired.latitude,
            Longitude: desired.longitude,
            HealthCheckSettings: {
              Enabled: desired.healthCheckPath !== undefined,
              Path: desired.healthCheckPath ?? "/",
            },
          };

          // Observe in the load balancer the props name (state may point at
          // one that was replaced), then ensure. `...NameTaken` after a miss
          // is a race with a peer reconcile; read it back.
          const stateId =
            output?.loadBalancerId === loadBalancerId ? output.originGroupId : undefined;
          const observed = yield* observe(loadBalancerId, stateId, name);
          const group =
            observed ??
            (yield* add({ loadBalancerId, Name: name, ...settings }).pipe(
              Effect.catchTag("LoadBalancerOriginGroupNameTaken", () =>
                observe(loadBalancerId, undefined, name),
              ),
            ));
          if (group?.Id === undefined) {
            return yield* new LoadBalancerUnexpectedResponse({
              message: `bunny.net origin group "${name}" of load balancer ${loadBalancerId} is taken, but can't be read`,
            });
          }

          // Sync the settings against what the group has now.
          const current = yield* toAttrs(loadBalancerId, group);
          const inSync =
            current.name === name &&
            current.enabled === desired.enabled &&
            current.priority === desired.priority &&
            current.weight === desired.weight &&
            current.originBalancing === desired.originBalancing &&
            current.latitude === desired.latitude &&
            current.longitude === desired.longitude &&
            current.healthCheckPath === desired.healthCheckPath;
          if (inSync) return current;
          const updated = yield* update({ loadBalancerId, id: group.Id, Name: name, ...settings });
          return yield* toAttrs(loadBalancerId, updated);
        }),

        // Deleting a group deletes its origins. A group whose load balancer
        // is gone went with it.
        delete: Effect.fn(function* ({ output }) {
          yield* del({ loadBalancerId: output.loadBalancerId, id: output.originGroupId }).pipe(
            Effect.catchTag(
              ["LoadBalancerNotFound", "LoadBalancerOriginGroupNotFound"],
              () => Effect.void,
            ),
          );
        }),
      };
    }),
  );
