import type { IPAssignment as FlyIPAssignment } from "@distilled.cloud/fly-io/machines";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Retry from "@distilled.cloud/fly-io/Retry";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { listOwnedApps } from "./App.ts";
import type { App } from "./App.ts";
import type { Providers } from "./Providers.ts";

/**
 * A resource-valued prop: the resource itself, or an Effect that produces
 * it (so `yield* App(...)` and `App(...)` both type-check).
 */
type Ref<T> = T | Effect.Effect<T, never, Providers>;

/**
 * Fly address family that receives traffic. Dedicated `v4` is billed and
 * may be rejected when the org has no IPv4 quota. Prefer `v6` (free) or
 * `shared_v4` (free) in tests. `private_v6` is a Flycast address: it is
 * reachable only from the organization's private network.
 */
export type IngressIpAssignmentType = "v4" | "v6" | "shared_v4" | "private_v6";

/**
 * Static outbound address of the App's Machines in one region. It
 * receives no traffic. `egress_v4` is billed.
 */
export type EgressIpAssignmentType = "egress_v4" | "egress_v6";

/** Fly IP family allocated onto an App. */
export type IpAssignmentType = IngressIpAssignmentType | EgressIpAssignmentType;

interface IpAssignmentBaseProps {
  /**
   * Parent Fly App. Accepts a `Fly.App` resource or an Effect that
   * produces one. Changing the App replaces the assignment.
   */
  app: Ref<App>;
  /**
   * Organization slug. Defaults to the current token's org. Not a
   * replacement key.
   */
  orgSlug?: string;
}

/** Props for an address that receives traffic. */
export interface IngressIpAssignmentProps extends IpAssignmentBaseProps {
  /**
   * Address family to allocate. `v6` is a dedicated IPv6 (free).
   * `shared_v4` is a shared Anycast IPv4 (free). `v4` is a dedicated
   * IPv4 (billed; may 400 when the org is over quota). `private_v6` is
   * a Flycast IPv6 (free) that Fly's proxy serves only inside the
   * private network. Changing type replaces the assignment.
   */
  type: IngressIpAssignmentType;
  /**
   * Region for a dedicated address. Changing it replaces the assignment.
   */
  region?: string;
  /**
   * Private network a `private_v6` address is reachable from. Defaults
   * to the organization's network. Create-only; changing it replaces.
   */
  network?: string;
  /**
   * Fly proxy service this address is bound to. Changing it replaces
   * the assignment.
   */
  serviceName?: string;
}

/** Props for a static outbound address. */
export interface EgressIpAssignmentProps extends IpAssignmentBaseProps {
  /**
   * Static outbound address family. `egress_v4` is billed. Changing
   * type replaces the assignment.
   */
  type: EgressIpAssignmentType;
  /**
   * Region whose Machines send their traffic from this address.
   * Changing it replaces the assignment.
   */
  region: string;
  /** Egress addresses belong to no private network. */
  network?: never;
  /** Egress addresses are not bound to a proxy service. */
  serviceName?: never;
}

export type IpAssignmentProps = IngressIpAssignmentProps | EgressIpAssignmentProps;

export type IpAssignment = Resource<
  "Fly.IpAssignment",
  IpAssignmentProps,
  {
    /** Physical Fly App name the address is assigned to. */
    appName: string;
    /** Allocated address. Identity of the assignment. */
    ip: string;
    /** Observed address family. */
    type: IpAssignmentType;
    /** Region for a dedicated address, if set. */
    region: string | undefined;
    /** Fly proxy service this address is bound to, if set. */
    serviceName: string | undefined;
    /** Whether the address is a shared Anycast IPv4. */
    shared: boolean;
    /**
     * Named private network a `private_v6` address is reachable from.
     * `undefined` for the organization's default network and for public
     * addresses.
     */
    network: string | undefined;
    /** RFC3339 creation timestamp, if the API returned one. */
    createdAt: string | undefined;
  },
  never,
  Providers,
  IpAssignmentLookup
>;

/**
 * Props for {@link IpAssignment.lookup}: find an address this stack
 * doesn't manage by its App and IP.
 */
export interface IpAssignmentLookup {
  /** Fly App name the address is assigned to. */
  appName: string;
  /** The allocated address. */
  ip: string;
}

const resolveIpAssignmentProps = (
  props: IpAssignmentProps | Effect.Effect<IpAssignmentProps, never, Providers>,
): Effect.Effect<IpAssignmentProps, never, Providers> =>
  Effect.gen(function* () {
    const resolved = Effect.isEffect(props) ? yield* props : props;
    if (globalThis.__ALCHEMY_RUNTIME__) return resolved;
    const app = Effect.isEffect(resolved.app)
      ? yield* resolved.app as Effect.Effect<App, never, Providers>
      : resolved.app;
    return { ...resolved, app };
  });

const IpAssignmentResource = Resource<IpAssignment>("Fly.IpAssignment");

/**
 * A Fly.IpAssignment is an address on an {@link App}. A {@link Service}
 * publishes ports. Fly's proxy load-balances `{app}.fly.dev` across
 * Machines that publish a proxy service.
 *
 * Identity is the allocated `ip`. There is no in-place update.
 *
 * @see https://fly.io/docs/networking/services/
 *
 * ### Shared IPv4
 * `shared_v4` is a shared Anycast IPv4. It is free. This is what you
 * want for fly.dev over IPv4. Yield it next to the Service.
 *
 * **Example:** Allocate shared_v4
 * ```typescript
 * export const PublicIp = Fly.IpAssignment("Shared", {
 *   app: Site,
 *   type: "shared_v4",
 * });
 * ```
 *
 * :::caution[Changing `type` or `app` replaces the assignment]
 * A new address is allocated. The old one is released.
 * :::
 *
 * ### Dedicated IPv6
 * `v6` is a dedicated IPv6. It is free.
 *
 * **Example:** Allocate v6
 * ```typescript
 * export const V6 = Fly.IpAssignment("V6", {
 *   app: Site,
 *   type: "v6",
 * });
 * ```
 *
 * ### Dedicated IPv4
 * `v4` is a billed dedicated IPv4. It may 400 if the org has no
 * quota. Prefer `shared_v4` or `v6` in tests.
 *
 * **Example:** Allocate v4
 * ```typescript
 * export const Dedicated = Fly.IpAssignment("Dedicated", {
 *   app: Site,
 *   type: "v4",
 * });
 * ```
 *
 * ### Flycast (private IPv6)
 * `private_v6` is a Flycast address. Fly's proxy serves it only inside
 * the organization's private network, at `{app}.flycast`. It is free.
 * Use it for a backend that another App calls and the internet must
 * not reach. Requests still go through the proxy, so blue/green
 * cordoning, `autostart`, and `autostop` keep working. Allocate no
 * public address on the same App.
 *
 * **Example:** Allocate private_v6
 * ```typescript
 * export const Private = Fly.IpAssignment("Private", {
 *   app: Backend,
 *   type: "private_v6",
 * });
 * ```
 *
 * ### Static egress
 * `egress_v4` and `egress_v6` are static outbound addresses. The App's
 * Machines in `region` send their traffic from them, across deploys and
 * Machine replacement. They receive no traffic. `region` is required and
 * `egress_v4` is billed. Fly applies a new address to running Machines
 * within 5 to 10 minutes.
 *
 * **Example:** Static egress in iad
 * ```typescript
 * export const EgressV4 = Fly.IpAssignment("EgressV4", {
 *   app: Site,
 *   type: "egress_v4",
 *   region: "iad",
 * });
 * export const EgressV6 = Fly.IpAssignment("EgressV6", {
 *   app: Site,
 *   type: "egress_v6",
 *   region: "iad",
 * });
 * ```
 *
 * ### Region
 * `region` pins a dedicated address. Shared Anycast ignores it. See
 * [Regions](/fly/compute/regions) for the list of codes.
 *
 * **Example:** Dedicated IPv4 in iad
 * ```typescript
 * export const Dedicated = Fly.IpAssignment("Dedicated", {
 *   app: Site,
 *   type: "v4",
 *   region: "iad",
 * });
 * ```
 *
 * :::caution[Changing `region` replaces the assignment]
 * A new address is allocated in the new region.
 * :::
 *
 * ### Service name
 * `serviceName` binds the address to a Fly proxy service. Changing it
 * replaces the assignment.
 *
 * **Example:** Bind to a named service
 * ```typescript
 * export const PublicIp = Fly.IpAssignment("Shared", {
 *   app: Site,
 *   type: "shared_v4",
 *   serviceName: "http",
 * });
 * ```
 *
 * :::caution[Changing `serviceName` replaces the assignment]
 * A new address is allocated bound to the new service.
 * :::
 *
 * ### Isolated network
 * `network` names the private network a `private_v6` address is
 * reachable from. Create-only.
 *
 * **Example:** Custom network
 * ```typescript
 * export const Private = Fly.IpAssignment("Private", {
 *   app: Backend,
 *   type: "private_v6",
 *   network: "tenant-a",
 * });
 * ```
 *
 * :::caution[Changing `network` replaces the assignment]
 * A new address is allocated on the new network.
 * :::
 *
 * ### Organization
 * `orgSlug` defaults to the current token's org. It is not a
 * replacement key.
 *
 * **Example:** Pin an org
 * ```typescript
 * export const PublicIp = Fly.IpAssignment("Shared", {
 *   app: Site,
 *   type: "shared_v4",
 *   orgSlug: "my-org",
 * });
 * ```
 *
 * ### Yield with a Service
 * Allocate the address on the same App as the Service. `api.url` is
 * `https://{appName}.fly.dev`.
 *
 * **Example:** Stack outputs
 * ```typescript
 * export default Alchemy.Stack(
 *   "MyApp",
 *   { providers: Fly.providers(), state: Alchemy.localState() },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     const ip = yield* PublicIp;
 *     return { url: api.url, ip: ip.ip };
 *   }),
 * );
 * ```
 *
 * ### Looking up an existing address
 * `IpAssignment.lookup` references an address Alchemy doesn't manage
 * (allocated with `fly ips allocate-v4` or by another stack). It is read
 * during plan/deploy, never allocated or released.
 *
 * **Example:** Reference an existing address
 * ```typescript
 * const ip = Fly.IpAssignment.lookup({
 *   appName: "my-site",
 *   ip: "2a09:8280:1::1",
 * });
 * ```
 *
 * ### Taking over an existing address
 * Fly addresses carry no ownership tags, so an address already on the App
 * that matches `type`, `region`, `serviceName` and `network` is refused with
 * `OwnedBySomeoneElse`. Pipe through `adopt(true)` (or deploy with `--adopt`)
 * to manage it. Only an `egress_v4` or `egress_v6` assignment matches,
 * adopts or releases an egress address.
 *
 * **Example:** Adopt an existing Flycast address
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * export const Flycast = Fly.IpAssignment("Flycast", {
 *   app: Site,
 *   type: "private_v6",
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product App
 */
export const IpAssignment: typeof IpAssignmentResource = Object.assign(
  (id: string, props: IpAssignmentProps | Effect.Effect<IpAssignmentProps, never, Providers>) =>
    IpAssignmentResource(id, resolveIpAssignmentProps(props)),
  IpAssignmentResource,
);

export class IpAssignmentNotCreated extends Data.TaggedError("Fly.IpAssignmentNotCreated")<{
  appName: string;
  type: IpAssignmentType;
}> {}

export class IpAssignmentAppMissing extends Data.TaggedError("Fly.IpAssignmentAppMissing")<{
  type: IpAssignmentType;
}> {}

const appNameOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  if (Output.isExpr(value) || Effect.isEffect(value)) return undefined;
  const rec = value as { appName?: unknown; name?: unknown };
  if (typeof rec.appName === "string" && rec.appName.length > 0) {
    return rec.appName;
  }
  if (typeof rec.name === "string" && rec.name.length > 0) {
    return rec.name;
  }
  return undefined;
};

const isEgress = (assignment: FlyIPAssignment): boolean =>
  assignment.egress === true ||
  assignment.type === "egress_v4" ||
  assignment.type === "egress_v6" ||
  assignment.type === "egress_pair";

const normalizeOptional = (value: string | null | undefined): string | undefined =>
  value !== undefined && value !== null && value.length > 0 ? value : undefined;

const isDefaultRegion = (region: string | null | undefined): boolean => {
  const normalized = normalizeOptional(region);
  return normalized === undefined || normalized === "global";
};

const sameRegion = (desired: string | undefined, observed: string | null | undefined): boolean =>
  isDefaultRegion(desired)
    ? isDefaultRegion(observed)
    : normalizeOptional(desired) === normalizeOptional(observed);

const sameServiceName = (
  desired: string | undefined,
  observed: string | null | undefined,
): boolean => normalizeOptional(desired) === normalizeOptional(observed);

const isEgressType = (type: IpAssignmentType | undefined): type is EgressIpAssignmentType =>
  type === "egress_v4" || type === "egress_v6";

const asType = (value: string | undefined): IpAssignmentType | undefined =>
  value === "v4" ||
  value === "v6" ||
  value === "shared_v4" ||
  value === "private_v6" ||
  value === "egress_v4" ||
  value === "egress_v6"
    ? value
    : undefined;

/**
 * Fly omits `type` from IP assignment responses. Only Flycast addresses carry
 * a `network` (its name is empty for the organization's default network).
 */
const isFlycast = (assignment: FlyIPAssignment) =>
  assignment.network !== undefined && assignment.network !== null;

const networkOf = (assignment: FlyIPAssignment) => assignment.network?.name || undefined;

const inferType = (assignment: FlyIPAssignment, fallback?: IpAssignmentType): IpAssignmentType => {
  const wire = asType(assignment.type);
  if (wire !== undefined) return wire;
  if (isEgress(assignment)) return (assignment.ip ?? "").includes(":") ? "egress_v6" : "egress_v4";
  if (assignment.shared === true) return "shared_v4";
  if (isFlycast(assignment)) return "private_v6";
  const ip = assignment.ip ?? "";
  if (ip.includes(":")) return "v6";
  if (fallback !== undefined) return fallback;
  return ip.length > 0 ? "v4" : (fallback ?? "v4");
};

const toAttrs = (
  appName: string,
  assignment: FlyIPAssignment,
  fallbackType?: IpAssignmentType,
): IpAssignment["Attributes"] => {
  const type = inferType(assignment, fallbackType);
  return {
    appName,
    ip: assignment.ip ?? "",
    type,
    region: normalizeOptional(assignment.region),
    serviceName: normalizeOptional(assignment.service_name),
    shared: type === "shared_v4" || assignment.shared === true,
    network: networkOf(assignment),
    createdAt: normalizeOptional(assignment.created_at),
  };
};

const matchesDesired = (
  assignment: FlyIPAssignment,
  news: Pick<IpAssignmentProps, "type" | "region" | "serviceName" | "network">,
): boolean => {
  if (isEgress(assignment) !== isEgressType(news.type)) return false;
  if (inferType(assignment, news.type) !== news.type) return false;
  if (news.type === "private_v6" && networkOf(assignment) !== normalizeOptional(news.network)) {
    return false;
  }
  if (!sameRegion(news.region, assignment.region)) {
    return false;
  }
  if (!sameServiceName(news.serviceName, assignment.service_name)) {
    return false;
  }
  return true;
};

const listAssignments = (appName: string) =>
  machines.listAppIPAssignments({ app_name: appName }).pipe(
    Effect.map((res) => res.ips ?? []),
    Effect.catchTag(["NotFound", "Forbidden"], () => Effect.succeed([] as FlyIPAssignment[])),
  );

/**
 * Addresses of one kind: egress addresses for an egress `type`, every other
 * address otherwise. An IpAssignment never sees the other kind.
 */
const listAssignmentsOfKind = (appName: string, type: IpAssignmentType | undefined) =>
  listAssignments(appName).pipe(
    Effect.map((ips) => ips.filter((item) => isEgress(item) === isEgressType(type))),
  );

const listIngressAssignments = (appName: string) => listAssignmentsOfKind(appName, undefined);

const findAnyByIp = (appName: string, ip: string) =>
  listAssignments(appName).pipe(Effect.map((ips) => ips.find((item) => item.ip === ip)));

const findByIp = (appName: string, ip: string, type: IpAssignmentType | undefined) =>
  listAssignmentsOfKind(appName, type).pipe(
    Effect.map((ips) => ips.find((item) => item.ip === ip)),
  );

const findMatching = (
  appName: string,
  news: Pick<IpAssignmentProps, "type" | "region" | "serviceName" | "network">,
) =>
  listAssignmentsOfKind(appName, news.type).pipe(
    Effect.map((ips) => ips.find((item) => matchesDesired(item, news))),
  );

const TRANSIENT_IP_CREATE_ERRORS = [
  "InternalServerError",
  "BadGateway",
  "ServiceUnavailable",
  "GatewayTimeout",
  "TooManyRequests",
  "HttpClientError",
] as const;

const TRANSIENT_IP_CREATE_ERROR_SET: ReadonlySet<string> = new Set(TRANSIENT_IP_CREATE_ERRORS);

const isTransientIpCreateError = (error: { readonly _tag: string }) =>
  TRANSIENT_IP_CREATE_ERROR_SET.has(error._tag);

const waitUntilIpsGone = (appName: string, ips: ReadonlySet<string>) =>
  ips.size === 0
    ? Effect.void
    : listAssignments(appName).pipe(
        Effect.map((current) =>
          current.every((item) => {
            const ip = normalizeOptional(item.ip);
            return ip === undefined || !ips.has(ip);
          }),
        ),
        Effect.repeat({
          schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]),
          until: (gone) => gone,
          times: 10,
        }),
        Effect.asVoid,
      );

/** Whether the App has any address reachable from the internet. */
export const hasPublicAddress = (appName: string) =>
  listIngressAssignments(appName).pipe(
    Effect.map((ips) => ips.some((item) => inferType(item) !== "private_v6")),
  );

/**
 * Converge the addresses of an App a {@link Service} owns. Every owned App
 * gets a Flycast address on its private network (the organization's
 * default network when `network` is omitted). A public App also gets a
 * shared IPv4 and an IPv6; a private one has every public address
 * released. All three types are free.
 */
export const syncOwnedAppAddresses = Effect.fn(function* (
  appName: string,
  isPublic: boolean,
  network?: string,
) {
  const desiredNetwork = normalizeOptional(network);
  const observed = yield* listIngressAssignments(appName);
  const isDesiredFlycast = (item: FlyIPAssignment) =>
    inferType(item) === "private_v6" && networkOf(item) === desiredNetwork;
  const creates: Array<{
    readonly type: "private_v6" | "shared_v4" | "v6";
    readonly network?: string;
  }> = [];
  if (!observed.some(isDesiredFlycast)) {
    creates.push({ type: "private_v6", network: desiredNetwork });
  }
  if (isPublic) {
    for (const type of ["shared_v4", "v6"] as const) {
      if (!observed.some((item) => inferType(item) === type)) {
        creates.push({ type });
      }
    }
  }
  yield* Effect.forEach(
    creates,
    ({ type, network: targetNetwork }) => {
      const request = machines.createAppIPAssignment(
        type === "private_v6"
          ? { app_name: appName, type, network: targetNetwork }
          : { app_name: appName, type },
      );
      if (type !== "v6") {
        return request.pipe(
          Effect.asVoid,
          Effect.catchTag("Conflict", () => Effect.void),
        );
      }
      // Fly allows multiple public `v6` allocations on one App, so observe
      // before retrying transient errors instead of letting the SDK replay blindly.
      return request.pipe(
        Retry.none,
        Effect.asVoid,
        Effect.catchTag("Conflict", () => Effect.void),
        Effect.catchTag(TRANSIENT_IP_CREATE_ERRORS, (error) =>
          listIngressAssignments(appName).pipe(
            Effect.flatMap((ips) =>
              ips.some((item) => inferType(item) === "v6") ? Effect.void : Effect.fail(error),
            ),
          ),
        ),
        Effect.retry({
          while: isTransientIpCreateError,
          times: 3,
          schedule: Schedule.exponential("250 millis"),
        }),
      );
    },
    { concurrency: 3, discard: true },
  );
  // Release public addresses of a private Service and Flycast addresses
  // on any other network.
  const obsolete = observed.flatMap((item) => {
    const ip = normalizeOptional(item.ip);
    if (
      ip === undefined ||
      isDesiredFlycast(item) ||
      (isPublic && inferType(item) !== "private_v6")
    ) {
      return [];
    }
    return [ip];
  });
  const deleted = yield* Effect.forEach(
    obsolete,
    (ip) =>
      machines.deleteAppIPAssignment({ app_name: appName, ip }).pipe(
        Effect.as(ip),
        Effect.catchTag("NotFound", () => Effect.undefined),
      ),
    { concurrency: 4 },
  );
  const deletedIps = new Set(deleted.filter((ip): ip is string => ip !== undefined));
  yield* waitUntilIpsGone(appName, deletedIps);
});

/**
 * Add a Flycast address on `network` to an App a {@link Service} shares,
 * so bound callers can reach it. Only ever adds; the address is removed
 * with the App.
 */
export const ensureFlycastAddress = Effect.fn(function* (appName: string, network?: string) {
  const desiredNetwork = normalizeOptional(network);
  const observed = yield* listIngressAssignments(appName);
  if (
    observed.some((item) => inferType(item) === "private_v6" && networkOf(item) === desiredNetwork)
  )
    return;
  yield* machines
    .createAppIPAssignment({ app_name: appName, type: "private_v6", network: desiredNetwork })
    .pipe(Effect.catchTag("Conflict", () => Effect.undefined));
});

export const IpAssignmentProvider = () =>
  Provider.succeed(IpAssignment, {
    stables: ["ip", "appName", "type", "region"],
    nuke: { dependsOn: ["Fly.App"] },

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (
        news === undefined ||
        output === undefined ||
        Output.isExpr(news) ||
        Effect.isEffect(news) ||
        !("type" in news)
      ) {
        return undefined;
      }
      if (
        !isResolved(news.app) ||
        !isResolved(news.type) ||
        !isResolved(news.region) ||
        !isResolved(news.serviceName) ||
        !isResolved(news.network)
      ) {
        return { action: "replace" as const };
      }
      const appName = appNameOf(news.app);
      const appChanged = appName !== undefined && appName !== output.appName;
      const typeChanged = news.type !== output.type;
      const regionChanged = !sameRegion(news.region, output.region);
      const serviceChanged = !sameServiceName(news.serviceName, output.serviceName);
      const networkChanged =
        normalizeOptional(news.network) !==
        normalizeOptional(olds !== undefined ? olds.network : output.network);
      if (appChanged || typeChanged || regionChanged || serviceChanged || networkChanged) {
        return { action: "replace" as const };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ appName, ip }) {
      const found = yield* findAnyByIp(appName, ip);
      return found?.ip === undefined ? undefined : toAttrs(appName, found);
    }),

    read: Effect.fn(function* ({ olds, output, previous }) {
      const appName = output?.appName ?? appNameOf(olds?.app);
      if (appName === undefined) return undefined;
      const found =
        output?.ip !== undefined && output.ip.length > 0
          ? yield* findByIp(appName, output.ip, output.type)
          : olds !== undefined
            ? yield* findMatching(appName, olds)
            : undefined;
      if (found === undefined || found.ip === undefined) return undefined;
      const attrs = toAttrs(appName, found, output?.type ?? olds?.type);
      if (output !== undefined) return attrs;
      const isPrevious =
        previous !== undefined && previous.appName === attrs.appName && previous.ip === attrs.ip;
      return isPrevious ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const apps = yield* listOwnedApps();
      const rows = yield* Effect.forEach(
        apps,
        (app) =>
          listAssignments(app.appName).pipe(
            Effect.map((ips) =>
              ips
                .filter((item) => item.ip !== undefined && item.ip.length > 0)
                .map((item) => toAttrs(app.appName, item)),
            ),
          ),
        { concurrency: 8 },
      );
      return rows.flat();
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? ({} as IpAssignmentProps);
      const appName = appNameOf(props.app) ?? output?.appName;
      if (appName === undefined) {
        return yield* new IpAssignmentAppMissing({ type: props.type });
      }

      // Observe by cached ip.
      const existingAssignments = yield* listAssignmentsOfKind(appName, props.type);
      let current =
        output?.ip !== undefined && output.ip.length > 0
          ? existingAssignments.find((item) => item.ip === output.ip)
          : undefined;

      if (current === undefined) {
        const existingIps = new Set(
          existingAssignments
            .map((item) => item.ip)
            .filter((ip): ip is string => ip !== undefined && ip.length > 0),
        );
        // Fly can allocate the address and still answer 500, so blindly retrying the create
        // allocates a second one. Retry by hand instead, looking the address up after each 500:
        // only a matching address that was absent before the first attempt is ours.
        let sawInternalError = false;
        const matchIn = (ips: ReadonlyArray<FlyIPAssignment>, excludeIps?: ReadonlySet<string>) =>
          ips.find((item) => {
            const ip = normalizeOptional(item.ip);
            return (
              ip !== undefined &&
              (excludeIps === undefined || !excludeIps.has(ip)) &&
              matchesDesired(item, props)
            );
          });
        const findCreated = () =>
          listAssignmentsOfKind(appName, props.type).pipe(
            Effect.map((ips) => matchIn(ips, existingIps)),
          );
        current = yield* machines
          .createAppIPAssignment({
            app_name: appName,
            type: props.type,
            region: props.region,
            network: props.network,
            org_slug: props.orgSlug,
            service_name: props.serviceName,
          })
          .pipe(
            Retry.none,
            Effect.catchTags({
              Conflict: (error) =>
                Effect.gen(function* () {
                  const ips = yield* listAssignmentsOfKind(appName, props.type);
                  if (sawInternalError) {
                    const created = matchIn(ips, existingIps);
                    if (created !== undefined) return created;
                  }
                  const existing = matchIn(ips);
                  if (existing !== undefined) {
                    // Refuse silent takeover on a create conflict; re-run with `--adopt` or `adopt(true)`.
                    return yield* new OwnedBySomeoneElse({
                      message: `An existing ${props.type} IP assignment (${existing.ip}) on app '${appName}' is not owned by this resource. Re-run with \`--adopt\` (or \`adopt(true)\`) to take it over.`,
                      resourceType: "Fly.IpAssignment",
                      logicalId: id,
                      physicalName: existing.ip,
                    });
                  }
                  return yield* error;
                }),
              InternalServerError: (error) => {
                sawInternalError = true;
                return findCreated().pipe(
                  Effect.flatMap((found) =>
                    found === undefined ? Effect.fail(error) : Effect.succeed(found),
                  ),
                );
              },
            }),
            Effect.retry({
              while: (error) => error._tag === "InternalServerError",
              schedule: Schedule.exponential("500 millis"),
              times: 5,
            }),
            Effect.flatMap((created) => {
              const ip = normalizeOptional(created.ip);
              return ip !== undefined ? Effect.succeed({ ...created, ip }) : findCreated();
            }),
          );
      }

      const resolvedIp = current !== undefined ? normalizeOptional(current.ip) : undefined;
      if (current === undefined || resolvedIp === undefined) {
        return yield* new IpAssignmentNotCreated({ appName, type: props.type });
      }

      return toAttrs(appName, { ...current, ip: resolvedIp }, props.type);
    }),

    delete: Effect.fn(function* ({ output }) {
      const appName = output.appName;
      const ip = output.ip;
      if (appName.length === 0 || ip.length === 0) return;
      // State written before egress types existed may hold an egress address
      // adopted as an ingress match; never release an address of the other kind.
      const observed = yield* findAnyByIp(appName, ip);
      if (observed !== undefined && isEgress(observed) !== isEgressType(output.type)) return;
      const deleted = yield* machines.deleteAppIPAssignment({ app_name: appName, ip }).pipe(
        Effect.as(true),
        Effect.catchTag("NotFound", () => Effect.succeed(false)),
      );
      if (deleted) {
        yield* waitUntilIpsGone(appName, new Set([ip]));
      }
    }),
  });
