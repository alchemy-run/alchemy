import * as core from "@distilled.cloud/bunny/core";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { LoadBalancerUnexpectedResponse } from "./LoadBalancer.ts";

/** What an origin sends requests to. */
export type OriginType = "standard" | "storage-zone" | "edge-script" | "magic-containers";

/** A Magic Containers CDN endpoint an origin sends requests to. */
export interface MagicContainersOrigin {
  /** Id of the Magic Containers app. */
  appId: string;
  /** Id of the app's CDN endpoint. Anycast endpoints are not supported. */
  endpointId: string;
}

export interface OriginProps {
  /**
   * Id of the load balancer the origin belongs to.
   *
   * Changing it replaces the origin.
   */
  loadBalancerId: number;
  /**
   * Id of the origin group the origin belongs to.
   *
   * Changing it replaces the origin.
   */
  originGroupId: number;
  /**
   * Name of the origin, unique within the load balancer (across all of its
   * groups). If omitted, a unique name is generated.
   *
   * Changing it replaces the origin.
   */
  name?: string;
  /**
   * Whether the origin receives traffic. A disabled origin gets none, not
   * even failover traffic.
   * @default true
   */
  enabled?: boolean;
  /**
   * Share of the group's traffic, 1 to 255, when the group's
   * `originBalancing` is `weighted-random`.
   * @default 100
   */
  weight?: number;
  /**
   * URL of an HTTP or HTTPS server to send requests to; it may hold a port
   * and a path prefix. Set exactly one of `url`, `storageZoneId`,
   * `edgeScriptId` and `magicContainers`.
   */
  url?: string;
  /**
   * `Host` header sent to the `url` server.
   * @default the host of `url`
   */
  hostHeader?: string;
  /**
   * Whether to verify the TLS certificate of the `url` server. Turn it off
   * only for a self-signed certificate.
   * @default true
   */
  verifySsl?: boolean;
  /** Id of a storage zone to serve requests from. */
  storageZoneId?: number;
  /** Id of a CDN edge script to send requests to. */
  edgeScriptId?: number;
  /** A Magic Containers CDN endpoint to send requests to. */
  magicContainers?: MagicContainersOrigin;
}

export interface OriginAttributes {
  /** Numeric id of the origin. */
  originId: number;
  /** Id of the origin group the origin belongs to. */
  originGroupId: number;
  /** Id of the load balancer the origin belongs to. */
  loadBalancerId: number;
  /** Name of the origin. */
  name: string;
  /** Whether the origin receives traffic. */
  enabled: boolean;
  /** Share of the group's traffic under weighted balancing. */
  weight: number;
  /** What the origin sends requests to. */
  type: OriginType;
  /** URL of the server, for a `standard` origin. */
  url: string | undefined;
  /** `Host` header sent to the server, when one is set. */
  hostHeader: string | undefined;
  /** Whether the server's TLS certificate is verified. */
  verifySsl: boolean;
  /** Id of the storage zone, for a `storage-zone` origin. */
  storageZoneId: number | undefined;
  /** Id of the edge script, for an `edge-script` origin. */
  edgeScriptId: number | undefined;
  /** The Magic Containers endpoint, for a `magic-containers` origin. */
  magicContainers: MagicContainersOrigin | undefined;
}

export type Origin = Resource<
  "Bunny.LoadBalancing.Origin",
  OriginProps,
  OriginAttributes,
  never,
  Providers
>;

/**
 * An origin of a bunny.net load balancer: one server, storage zone, edge
 * script or Magic Containers endpoint inside an origin group. A load
 * balancer holds up to 50 origins across its groups.
 *
 * An origin belongs to its group and is deleted with it.
 *
 * :::caution
 * Changing `loadBalancerId`, `originGroupId` or `name` replaces the origin.
 * With a `name` you chose, the old origin is deleted before the new one is
 * created, and its group sends it no traffic in between.
 * :::
 * @see https://bunny.net/docs/cdn/load-balancer/origins
 *
 * ### Creating an origin
 * **Example:** An HTTPS server
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Api", {});
 * const group = yield* Bunny.LoadBalancing.OriginGroup("Primary", {
 *   loadBalancerId: lb.loadBalancerId,
 * });
 * const origin = yield* Bunny.LoadBalancing.Origin("Frankfurt", {
 *   loadBalancerId: lb.loadBalancerId,
 *   originGroupId: group.originGroupId,
 *   url: "https://fra.api.example.com",
 * });
 * ```
 *
 * **Example:** A server behind an IP address with a self-signed certificate
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Api", {});
 * const group = yield* Bunny.LoadBalancing.OriginGroup("Primary", {
 *   loadBalancerId: lb.loadBalancerId,
 * });
 * const origin = yield* Bunny.LoadBalancing.Origin("Internal", {
 *   loadBalancerId: lb.loadBalancerId,
 *   originGroupId: group.originGroupId,
 *   url: "https://203.0.113.10:8443",
 *   hostHeader: "api.example.com",
 *   verifySsl: false,
 * });
 * ```
 *
 * ### Weighted traffic
 * **Example:** Send a tenth of the traffic to a canary
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Api", {});
 * const group = yield* Bunny.LoadBalancing.OriginGroup("Primary", {
 *   loadBalancerId: lb.loadBalancerId,
 *   originBalancing: "weighted-random",
 * });
 * const stable = yield* Bunny.LoadBalancing.Origin("Stable", {
 *   loadBalancerId: lb.loadBalancerId,
 *   originGroupId: group.originGroupId,
 *   url: "https://stable.api.example.com",
 *   weight: 90,
 * });
 * const canary = yield* Bunny.LoadBalancing.Origin("Canary", {
 *   loadBalancerId: lb.loadBalancerId,
 *   originGroupId: group.originGroupId,
 *   url: "https://canary.api.example.com",
 *   weight: 10,
 * });
 * ```
 *
 * ### Serving from a storage zone
 * **Example:** A storage zone as the fallback origin
 * ```typescript
 * const lb = yield* Bunny.LoadBalancing.LoadBalancer("Site", {});
 * const backup = yield* Bunny.LoadBalancing.OriginGroup("Backup", {
 *   loadBalancerId: lb.loadBalancerId,
 *   priority: 200,
 * });
 * const files = yield* Bunny.Storage.StorageZone("Fallback", {});
 * const origin = yield* Bunny.LoadBalancing.Origin("Static", {
 *   loadBalancerId: lb.loadBalancerId,
 *   originGroupId: backup.originGroupId,
 *   storageZoneId: files.storageZoneId,
 * });
 * ```
 *
 * @resource
 * @product Load Balancer
 */
export const Origin = Resource<Origin>("Bunny.LoadBalancing.Origin");

const TYPES: ReadonlyArray<OriginType> = [
  "standard",
  "storage-zone",
  "edge-script",
  "magic-containers",
];

const originName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 100, delimiter: "-" });

type Settings = Omit<OriginAttributes, "originId" | "originGroupId" | "loadBalancerId" | "name">;

const desiredOf = (props: OriginProps): Settings => {
  const type: OriginType =
    props.storageZoneId !== undefined
      ? "storage-zone"
      : props.edgeScriptId !== undefined
        ? "edge-script"
        : props.magicContainers !== undefined
          ? "magic-containers"
          : "standard";
  return {
    enabled: props.enabled ?? true,
    weight: props.weight ?? 100,
    type,
    url: type === "standard" ? props.url : undefined,
    hostHeader: type === "standard" ? props.hostHeader || undefined : undefined,
    verifySsl: type === "standard" ? (props.verifySsl ?? true) : true,
    storageZoneId: type === "storage-zone" ? props.storageZoneId : undefined,
    edgeScriptId: type === "edge-script" ? props.edgeScriptId : undefined,
    magicContainers: type === "magic-containers" ? props.magicContainers : undefined,
  };
};

const requestOf = (settings: Settings) => ({
  Enabled: settings.enabled,
  Weight: settings.weight,
  OriginType: TYPES.indexOf(settings.type),
  StorageZoneId: settings.storageZoneId,
  EdgeScriptId: settings.edgeScriptId,
  StandardOrigin:
    settings.type === "standard"
      ? {
          OriginUrl: settings.url,
          // An empty string clears the header; leaving it out keeps the old one.
          HostHeader: settings.hostHeader ?? "",
          VerifySsl: settings.verifySsl,
        }
      : undefined,
  MagicContainersOrigin: settings.magicContainers
    ? { AppId: settings.magicContainers.appId, EndPointId: settings.magicContainers.endpointId }
    : undefined,
});

export const OriginProvider = () =>
  Provider.effect(
    Origin,
    Effect.gen(function* () {
      const getBalancer = yield* core.getLoadBalancer;
      const add = yield* core.addLoadBalancerOrigin;
      const update = yield* core.updateLoadBalancerOrigin;
      const del = yield* core.deleteLoadBalancerOrigin;

      const toAttrs = Effect.fn(function* (
        loadBalancerId: number,
        originGroupId: number,
        origin: core.LoadBalancerOriginModel,
      ) {
        if (origin.Id === undefined || !origin.Name) {
          return yield* new LoadBalancerUnexpectedResponse({
            message: `bunny.net origin "${origin.Name ?? origin.Id}" of load balancer ${loadBalancerId} is missing its id or name`,
          });
        }
        const type = TYPES[origin.OriginType ?? 0] ?? "standard";
        const magic = origin.MagicContainersOrigin;
        return {
          originId: origin.Id,
          originGroupId,
          loadBalancerId,
          name: origin.Name,
          enabled: origin.Enabled ?? true,
          weight: origin.Weight ?? 100,
          type,
          url: origin.StandardOrigin?.OriginUrl ?? undefined,
          hostHeader: origin.StandardOrigin?.HostHeader || undefined,
          verifySsl: origin.StandardOrigin?.VerifySsl ?? true,
          storageZoneId: origin.StorageZoneId ?? undefined,
          edgeScriptId: origin.EdgeScriptId ?? undefined,
          magicContainers:
            magic?.AppId && magic.EndPointId
              ? { appId: magic.AppId, endpointId: magic.EndPointId }
              : undefined,
        } satisfies OriginAttributes;
      });

      // There is no call that reads one origin: find it in its load
      // balancer, by id when state has one, else by its name, which is
      // unique across the load balancer's groups.
      const observe = Effect.fn(function* (
        loadBalancerId: number,
        originId: number | undefined,
        name: string,
      ) {
        const lb = yield* getBalancer({ loadBalancerId }).pipe(
          Effect.catchTag("LoadBalancerNotFound", () => Effect.undefined),
        );
        const origins = (lb?.OriginGroups ?? []).flatMap((group) => {
          const originGroupId = group.Id;
          return originGroupId === undefined
            ? []
            : (group.Origins ?? []).map((origin) => ({ originGroupId, origin }));
        });
        return (
          origins.find(({ origin }) => originId !== undefined && origin.Id === originId) ??
          origins.find(({ origin }) => origin.Name === name)
        );
      });

      const remove = (loadBalancerId: number, originGroupId: number, originId: number) =>
        del({ loadBalancerId, originGroupId, originId }).pipe(
          Effect.catchTag(
            ["LoadBalancerNotFound", "LoadBalancerOriginNotFound"],
            () => Effect.void,
          ),
        );

      return {
        stables: ["originId", "originGroupId", "loadBalancerId", "name"],

        // Owned through the load balancer, whose delete removes its origins.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ id, news, output }) {
          if (!output) return undefined;
          // A name is unique in the load balancer, so an explicit one frees up first.
          const deleteFirst = "name" in news && news.name !== undefined;
          // An origin can't move. Both ids are stable on their resources,
          // so one is only unresolved when that resource is being replaced;
          // check them before the whole-props bailout below.
          if (
            !("loadBalancerId" in news) ||
            !isResolved(news.loadBalancerId) ||
            news.loadBalancerId !== output.loadBalancerId ||
            !("originGroupId" in news) ||
            !isResolved(news.originGroupId) ||
            news.originGroupId !== output.originGroupId
          ) {
            return { action: "replace", deleteFirst } as const;
          }
          if (!isResolved(news.name)) return undefined;
          const name = yield* originName(id, news.name);
          if (name !== output.name) return { action: "replace", deleteFirst } as const;
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const loadBalancerId = output?.loadBalancerId ?? olds?.loadBalancerId;
          if (loadBalancerId === undefined) return undefined;
          const name = output?.name ?? (yield* originName(id, olds?.name));
          const found = yield* observe(loadBalancerId, output?.originId, name);
          return found
            ? yield* toAttrs(loadBalancerId, found.originGroupId, found.origin)
            : undefined;
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const { loadBalancerId, originGroupId } = news;
          const name = yield* originName(id, news.name);
          const desired = desiredOf(news);
          const request = requestOf(desired);

          // Observe in the load balancer and group the props name (state
          // may point at ones that were replaced).
          const stateId = output?.loadBalancerId === loadBalancerId ? output.originId : undefined;
          const found = yield* observe(loadBalancerId, stateId, name);
          const observed = found?.originGroupId === originGroupId ? found.origin : undefined;

          // Ensure. `...NameTaken` after a miss is a race with a peer
          // reconcile; read it back.
          const origin =
            observed ??
            (yield* add({ loadBalancerId, originGroupId, Name: name, ...request }).pipe(
              Effect.catchTag("LoadBalancerOriginNameTaken", () =>
                observe(loadBalancerId, undefined, name).pipe(
                  Effect.map((raced) =>
                    raced?.originGroupId === originGroupId ? raced.origin : undefined,
                  ),
                ),
              ),
            ));
          if (origin?.Id === undefined) {
            return yield* new LoadBalancerUnexpectedResponse({
              message: `bunny.net origin "${name}" of load balancer ${loadBalancerId} is taken, but not in origin group ${originGroupId}`,
            });
          }

          // Sync the settings against what the origin has now.
          const current = yield* toAttrs(loadBalancerId, originGroupId, origin);
          const inSync =
            current.name === name &&
            current.enabled === desired.enabled &&
            current.weight === desired.weight &&
            current.type === desired.type &&
            current.url === desired.url &&
            current.hostHeader === desired.hostHeader &&
            current.verifySsl === desired.verifySsl &&
            current.storageZoneId === desired.storageZoneId &&
            current.edgeScriptId === desired.edgeScriptId &&
            current.magicContainers?.appId === desired.magicContainers?.appId &&
            current.magicContainers?.endpointId === desired.magicContainers?.endpointId;
          if (inSync) return current;
          const updated = yield* update({
            loadBalancerId,
            originGroupId,
            originId: origin.Id,
            Name: name,
            ...request,
          });
          return yield* toAttrs(loadBalancerId, originGroupId, updated);
        }),

        // An origin whose load balancer or group is gone went with it.
        delete: Effect.fn(function* ({ output }) {
          yield* remove(output.loadBalancerId, output.originGroupId, output.originId);
        }),
      };
    }),
  );
