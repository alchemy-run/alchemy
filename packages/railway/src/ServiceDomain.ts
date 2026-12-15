import { Query, type UnwrapPlan } from "@distilled.cloud/core/query";
import { Railway, type ServiceDomain as RailwayServiceDomain } from "@distilled.cloud/railway";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { environmentPatchCommit, waitUntilDeleted } from "./GraphQL.ts";
import { sanitizeRailwayName } from "./Metadata.ts";
import type { Providers } from "./Providers.ts";
import { withEnvironmentConfigLock } from "./transient.ts";

const domainFields = <E>(domain: Query<RailwayServiceDomain, E>) => ({
  id: domain.id,
  domain: domain.domain,
  serviceId: domain.serviceId,
  environmentId: domain.environmentId,
  projectId: domain.projectId,
  targetPort: domain.targetPort,
  suffix: domain.suffix,
  deletedAt: domain.deletedAt,
  syncStatus: domain.syncStatus,
});
type DomainsResponseServiceDomainsItem = UnwrapPlan<ReturnType<typeof domainFields>>;

const readServiceDomains = Query.fn((projectId: string, environmentId: string, serviceId: string) =>
  Railway.domains({ environmentId, projectId, serviceId }).serviceDomains.pipe(
    Query.map(domainFields),
  ),
);

const serviceDomainCreate = Query.fn((input: { environmentId: string; serviceId: string }) =>
  domainFields(Railway.serviceDomainCreate({ input })),
);

const serviceDomainUpdate = Query.fn(
  (input: {
    domain: string;
    environmentId: string;
    serviceDomainId: string;
    serviceId: string;
    targetPort?: number;
  }) => Railway.serviceDomainUpdate({ input }),
);

const serviceDomainDelete = Query.fn((id: string) => Railway.serviceDomainDelete({ id }));

/**
 * A Railway-generated `*.up.railway.app` hostname on a Service. Created
 * with `serviceDomainCreate`. Distinct from {@link CustomDomain} (a user
 * hostname).
 */
export type ServiceDomainRecord = {
  id: string;
  domain: string;
  serviceId: string;
  environmentId: string;
  projectId: string | undefined;
  targetPort: number | undefined;
  syncStatus: string;
  url: string;
};

/** Railway kept a different hostname than the `subdomain` claimed, e.g. one another service holds. */
export class ServiceDomainNotClaimed extends Data.TaggedError("Railway.ServiceDomainNotClaimed")<{
  serviceId: string;
  requested: string;
  observed: string;
}> {
  override get message() {
    return `Railway service ${this.serviceId} has domain ${this.observed}, not ${this.requested}`;
  }
}

export class ServiceDomainNotCreated extends Data.TaggedError("Railway.ServiceDomainNotCreated")<{
  serviceId: string;
  environmentId: string;
}> {}

/** The generated domain named in `publicDomain: { adopt }` was not found on the service. */
export class AdoptedServiceDomainNotFound extends Data.TaggedError(
  "Railway.AdoptedServiceDomainNotFound",
)<{
  readonly serviceId: string;
  readonly environmentId: string;
  readonly domain: string;
}> {
  override get message() {
    return `Railway service ${this.serviceId} has no generated domain '${this.domain}' to adopt.`;
  }
}

type CloudDomain = DomainsResponseServiceDomainsItem;

const isGone = (domain: CloudDomain | undefined) =>
  domain === undefined ||
  domain.deletedAt != null ||
  domain.syncStatus === "DELETED" ||
  domain.syncStatus === "DELETING";

const toRecord = (domain: CloudDomain): ServiceDomainRecord => ({
  id: domain.id,
  domain: domain.domain,
  serviceId: domain.serviceId,
  environmentId: domain.environmentId,
  projectId: domain.projectId ?? undefined,
  targetPort: domain.targetPort ?? undefined,
  syncStatus: domain.syncStatus,
  url: `https://${domain.domain}`,
});

export const listServiceDomains = (projectId: string, environmentId: string, serviceId: string) =>
  readServiceDomains(projectId, environmentId, serviceId).pipe(
    Effect.map((serviceDomains) => serviceDomains.filter((domain) => !isGone(domain))),
    Effect.catchTag("RailwayNotFound", () =>
      Effect.succeed([] as DomainsResponseServiceDomainsItem[]),
    ),
  );

const findCloudDomainById = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domainId: string;
}) =>
  readServiceDomains(input.projectId, input.environmentId, input.serviceId).pipe(
    Effect.map((serviceDomains) =>
      serviceDomains.find((candidate) => candidate.id === input.domainId),
    ),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

export const findServiceDomainById = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domainId: string;
}) {
  const domain = yield* findCloudDomainById(input);
  return domain === undefined || isGone(domain) ? undefined : toRecord(domain);
});

/** Case-insensitive match for a generated domain hostname on a service. */
export const matchServiceDomainByHostname = <T extends { readonly domain: string }>(
  domains: ReadonlyArray<T>,
  hostname: string,
): T | undefined => {
  const normalized = hostname.trim().toLowerCase();
  if (normalized.length === 0) return undefined;
  return domains.find((candidate) => candidate.domain.toLowerCase() === normalized);
};

export const findServiceDomainByHostname = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domain: string;
}) {
  const rows = yield* listServiceDomains(input.projectId, input.environmentId, input.serviceId);
  return Option.fromNullishOr(matchServiceDomainByHostname(rows, input.domain)).pipe(
    Option.map(toRecord),
  );
});

/**
 * Resolve the generated domain named by `publicDomain: { adopt }`.
 * Keeps an already-tracked domain when it matches (or when `subdomain`
 * manages its label); otherwise looks up by hostname and fails with
 * {@link AdoptedServiceDomainNotFound} instead of creating a second one.
 */
export const resolveAdoptedServiceDomain = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  adoptDomain: string;
  domainId?: string;
  subdomain?: string;
}) {
  const normalized = input.adoptDomain.trim().toLowerCase();
  const existing =
    input.domainId !== undefined
      ? yield* findServiceDomainById({
          projectId: input.projectId,
          environmentId: input.environmentId,
          serviceId: input.serviceId,
          domainId: input.domainId,
        })
      : undefined;
  if (
    existing !== undefined &&
    (input.subdomain !== undefined || existing.domain.toLowerCase() === normalized)
  ) {
    return existing;
  }
  const found = yield* findServiceDomainByHostname({
    projectId: input.projectId,
    environmentId: input.environmentId,
    serviceId: input.serviceId,
    domain: input.adoptDomain,
  });
  return yield* Effect.fromOption(found).pipe(
    Effect.mapError(
      () =>
        new AdoptedServiceDomainNotFound({
          serviceId: input.serviceId,
          environmentId: input.environmentId,
          domain: input.adoptDomain,
        }),
    ),
  );
});

export const deleteServiceDomainById = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domainId: string;
}) {
  yield* deleteOwnedServiceDomain(input);
});

/**
 * Remove the owned generated domain. Environment config is the source of
 * truth (`serviceDomains[id]: null`); GraphQL delete is the fallback.
 * Matches the recorded id and, if that id is missing from the live list,
 * the recorded hostname — never every generated domain.
 */
export const deleteOwnedServiceDomain = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domainId?: string;
  domain?: string;
}) {
  if (input.domainId === undefined && input.domain === undefined) return;

  const live = yield* listServiceDomains(input.projectId, input.environmentId, input.serviceId);
  const owned = live.filter(
    (row) =>
      (input.domainId !== undefined && row.id === input.domainId) ||
      (input.domain !== undefined && row.domain === input.domain),
  );
  const keys = new Set<string>([
    ...(input.domainId !== undefined ? [input.domainId] : []),
    ...owned.map((row) => row.id),
  ]);
  if (keys.size === 0) return;

  yield* withEnvironmentConfigLock(
    input.environmentId,
    environmentPatchCommit({
      environmentId: input.environmentId,
      commitMessage: "Remove Railway service domain",
      patch: {
        services: {
          [input.serviceId]: {
            networking: { serviceDomains: Object.fromEntries([...keys].map((id) => [id, null])) },
          },
        },
      },
    }),
  ).pipe(Effect.catchTag("RailwayNotFound", () => Effect.void));

  for (const row of owned) {
    if (row.syncStatus === "DELETING") continue;
    yield* withEnvironmentConfigLock(input.environmentId, serviceDomainDelete(row.id)).pipe(
      Effect.catchTag("RailwayNotFound", () => Effect.void),
      Effect.asVoid,
    );
  }

  yield* waitUntilDeleted(
    "ServiceDomain",
    [...keys].join(","),
    listServiceDomains(input.projectId, input.environmentId, input.serviceId).pipe(
      Effect.map(
        (rows) =>
          !rows.some(
            (row) =>
              keys.has(row.id) || (input.domain !== undefined && row.domain === input.domain),
          ),
      ),
    ),
    10,
  );
});

const listedOrUndefined = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domainId?: string | null;
}) =>
  listServiceDomains(input.projectId, input.environmentId, input.serviceId).pipe(
    Effect.map((rows) =>
      input.domainId === undefined
        ? (rows[0] as CloudDomain | undefined)
        : input.domainId === null
          ? undefined
          : rows.find((domain) => domain.id === input.domainId),
    ),
  );

/**
 * Railway's own IaC compiler writes generated domains through
 * `environmentPatchCommit` as `services[id].networking.serviceDomains[uuid]`.
 * The GraphQL `serviceDomainCreate` mutation is a convenience wrapper the
 * CLI also uses; the patch is what `.railway/railway.ts` apply goes through
 * (and what the environment schema documents as "make publicly accessible
 * over HTTP").
 *
 * @see https://backboard.railway.com/schema/environment.schema.json
 */
const createViaEnvironmentPatch = (input: { environmentId: string; serviceId: string }) =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const domainKey = yield* random.uuidV4();
    yield* withEnvironmentConfigLock(
      input.environmentId,
      environmentPatchCommit({
        environmentId: input.environmentId,
        commitMessage: "Generate Railway service domain",
        patch: {
          services: { [input.serviceId]: { networking: { serviceDomains: { [domainKey]: {} } } } },
        },
      }),
    );
    return domainKey;
  });

/**
 * Official CLI / public-API mutation. Same input as
 * `railway domain` (`environmentId` + `serviceId`; optional `targetPort`
 * is omitted on create — pinning a port while PORT is set makes Railway
 * reject the mutation).
 *
 * @see https://docs.railway.com/integrations/api/manage-domains
 */
const waitForServiceDomainById = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domainId: string;
}) =>
  findCloudDomainById(input).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (domain) => domain !== undefined && !isGone(domain),
      times: 8,
    }),
    Effect.map((domain) => (domain !== undefined && !isGone(domain) ? domain : undefined)),
  );

/**
 * The environment-config map key is supposed to be the GraphQL domain id,
 * but the live `domains` list can lag or mint a different id. Prefer the
 * patch key; otherwise take a domain that was not in the pre-patch set so
 * we do not claim a foreign generated domain and do not `serviceDomainCreate`
 * a second hostname.
 */
const waitForNewServiceDomain = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  preferId: string;
  preexistingIds: ReadonlySet<string>;
}) =>
  listServiceDomains(input.projectId, input.environmentId, input.serviceId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (rows) =>
        rows.some((domain) => domain.id === input.preferId || !input.preexistingIds.has(domain.id)),
      times: 10,
    }),
    Effect.map(
      (rows) =>
        rows.find((domain) => domain.id === input.preferId) ??
        rows.find((domain) => !input.preexistingIds.has(domain.id)),
    ),
  );

const createViaMutation = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domainId?: string;
}) => {
  const listed =
    input.domainId === undefined
      ? listedOrUndefined(input)
      : waitForServiceDomainById({ ...input, domainId: input.domainId });
  const missing = () =>
    new ServiceDomainNotCreated({ serviceId: input.serviceId, environmentId: input.environmentId });
  const listedOrFail = <E>(error: E) =>
    listed.pipe(
      Effect.flatMap((row) => (row !== undefined ? Effect.succeed(row) : Effect.fail(error))),
    );
  const create = serviceDomainCreate({
    environmentId: input.environmentId,
    serviceId: input.serviceId,
  }).pipe(
    Effect.flatMap((created) =>
      input.domainId === undefined ? listedOrFail(missing()) : Effect.succeed(created),
    ),
    Effect.catchTags({
      RailwayServiceDomainCreateFailed: (error) => listedOrFail(error),
      RailwayServiceInstanceNotFound: (error) =>
        input.domainId !== undefined ? listedOrFail(error) : Effect.fail(error),
    }),
    Effect.catchTag("RailwayValidationError", (error) => listedOrFail(error)),
  );

  return withEnvironmentConfigLock(input.environmentId, create).pipe(
    Effect.retry({
      while: (error) =>
        (input.domainId === undefined && error._tag === "RailwayServiceDomainCreateFailed") ||
        error._tag === "RailwayServiceInstanceNotFound",
      times: 10,
      schedule: Schedule.spaced("5 seconds"),
    }),
  );
};

/**
 * Terraform `railway_service_domain` requires `subdomain` and, after
 * create, immediately `serviceDomainUpdate`s to `{subdomain}.{suffix}`.
 * Create itself cannot take a subdomain — the GraphQL input only has
 * `environmentId` / `serviceId` / optional `targetPort`.
 *
 * @see https://github.com/terraform-community-providers/terraform-provider-railway/blob/master/internal/provider/resource_service_domain.go
 */
const desiredDomainName = (input: {
  subdomain: string | undefined;
  suffix: string | null | undefined;
}) => {
  if (input.subdomain === undefined || input.subdomain.length === 0) {
    return undefined;
  }
  if (input.suffix === undefined || input.suffix === null || input.suffix.length === 0) {
    return undefined;
  }
  const subdomain = sanitizeRailwayName(input.subdomain);
  return `${subdomain}.${input.suffix}`;
};

/** The suffix the domain record reports, or the current hostname's after its first label. */
const suffixOf = (domain: CloudDomain) =>
  domain.suffix != null && domain.suffix.length > 0
    ? domain.suffix
    : domain.domain.split(".").slice(1).join(".");

const syncDomain = (input: {
  current: CloudDomain;
  subdomain: string | undefined;
  targetPort: number | undefined;
}) => {
  const domainName = desiredDomainName({
    subdomain: input.subdomain,
    suffix: suffixOf(input.current),
  });
  const observedPort = input.current.targetPort ?? undefined;
  const rename = domainName !== undefined && domainName !== input.current.domain;
  const retarget = input.targetPort !== undefined && input.targetPort !== observedPort;
  if (!rename && !retarget) return Effect.undefined;
  return withEnvironmentConfigLock(
    input.current.environmentId,
    serviceDomainUpdate({
      domain: domainName ?? input.current.domain,
      environmentId: input.current.environmentId,
      serviceDomainId: input.current.id,
      serviceId: input.current.serviceId,
      ...(retarget ? { targetPort: input.targetPort } : {}),
    }),
  );
};

/**
 * Observe-ensure-sync a generated `*.up.railway.app` domain. Creates one
 * when missing (environment-config patch, then the public mutation),
 * claims a stable `{subdomain}.{suffix}` like Terraform, updates
 * `targetPort` in place, and returns the live record.
 *
 * Create itself cannot take a subdomain — Railway assigns
 * `{serviceName}-{environmentName}.up.railway.app`. That first DNS label
 * must be ≤ 63 characters or the API returns "please try again". Extra
 * environments are capped at 24 chars so a 32-char service still fits.
 */
export const ensureServiceDomain = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  domainId?: string | null;
  /** DNS label claimed via `serviceDomainUpdate`, Terraform-style. */
  subdomain?: string;
  targetPort?: number;
}) {
  let current: CloudDomain | undefined = yield* listedOrUndefined(input);

  let createdDomainId: string | undefined;
  if (current === undefined) {
    const preexisting = yield* listServiceDomains(
      input.projectId,
      input.environmentId,
      input.serviceId,
    );
    createdDomainId = yield* createViaEnvironmentPatch({
      environmentId: input.environmentId,
      serviceId: input.serviceId,
    });
    current = yield* waitForNewServiceDomain({
      projectId: input.projectId,
      environmentId: input.environmentId,
      serviceId: input.serviceId,
      preferId: createdDomainId,
      preexistingIds: new Set(preexisting.map((domain) => domain.id)),
    });
  }

  if (current === undefined) {
    if (input.domainId === undefined) {
      current = yield* createViaMutation({
        projectId: input.projectId,
        environmentId: input.environmentId,
        serviceId: input.serviceId,
      });
    } else {
      const domainId = createdDomainId;
      if (domainId === undefined) {
        return yield* new ServiceDomainNotCreated({
          serviceId: input.serviceId,
          environmentId: input.environmentId,
        });
      }
      current = yield* createViaMutation({ ...input, domainId });
    }
  }

  if (current === undefined || isGone(current)) {
    return yield* new ServiceDomainNotCreated({
      serviceId: input.serviceId,
      environmentId: input.environmentId,
    });
  }

  yield* syncDomain({ current, subdomain: input.subdomain, targetPort: input.targetPort });

  const requested = desiredDomainName({ subdomain: input.subdomain, suffix: suffixOf(current) });
  const domainId = current.id;
  current =
    (yield* listedOrUndefined({ ...input, domainId }).pipe(
      // The domains list shows a rename a moment after it lands.
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (row) => requested === undefined || row?.domain === requested,
        times: 10,
      }),
    )) ?? current;

  if (current === undefined || isGone(current)) {
    return yield* new ServiceDomainNotCreated({
      serviceId: input.serviceId,
      environmentId: input.environmentId,
    });
  }

  if (requested !== undefined && requested !== current.domain) {
    return yield* new ServiceDomainNotClaimed({
      serviceId: input.serviceId,
      requested,
      observed: current.domain,
    });
  }

  return toRecord(current);
});

/** The Service a generated domain is on: a `Railway.Service`, or its ids. */
export type ServiceDomainService = {
  readonly serviceId: string;
  readonly projectId: string;
  readonly environmentId: string;
};

export interface ServiceDomainProps {
  /**
   * The Service the domain is on. Accepts a `Railway.Service` or its
   * `{ serviceId, projectId, environmentId }`. Changing it replaces the
   * domain.
   */
  service: ServiceDomainService | Effect.Effect<ServiceDomainService, never, Providers>;
  /**
   * The port of the Service the domain sends requests to.
   */
  targetPort: number;
  /**
   * DNS label to claim, so the URL is `https://{subdomain}.up.railway.app`
   * and known before the domain exists. The label is global across
   * Railway: a label another service holds fails the deploy.
   * @default the name Railway generates
   */
  subdomain?: string;
}

export type ServiceDomain = Resource<
  "Railway.ServiceDomain",
  ServiceDomainProps,
  {
    /** Railway service domain id. */
    domainId: string;
    /** The generated hostname (`*.up.railway.app`). */
    domain: string;
    /** Public `https://{domain}` URL. */
    url: string;
    /** The port of the Service the domain sends requests to. */
    targetPort: number | undefined;
    /** Service the domain is on. */
    serviceId: string;
    /** Project of the Service. */
    projectId: string;
    /** Environment the domain lives in. */
    environmentId: string;
  },
  never,
  Providers
>;

/**
 * A generated `*.up.railway.app` domain on a Service, beside the one the
 * Service manages itself. Each domain sends requests to one port, so a
 * Service that listens on several ports takes one domain for each.
 *
 * @see https://docs.railway.com/networking/domains/working-with-domains
 *
 * ### A second port
 * A `Railway.Service` publishes its `port` on a domain of its own. Add a
 * `ServiceDomain` for each further port.
 *
 * **Example:** An admin port on its own domain
 * ```typescript
 * const site = yield* Railway.Project("Site");
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   image: "ghcr.io/acme/api:1",
 *   port: 8080,
 * });
 * const admin = yield* Railway.ServiceDomain("Admin", {
 *   service: api,
 *   targetPort: 9000,
 * });
 * // admin.url: https://….up.railway.app, sent to port 9000
 * ```
 *
 * ### A name known up front
 * `subdomain` claims the domain's first label, so its URL can be written
 * down before the deploy.
 *
 * **Example:** A claimed label
 * ```typescript
 * const admin = yield* Railway.ServiceDomain("Admin", {
 *   service: api,
 *   targetPort: 9000,
 *   subdomain: "acme-admin",
 * });
 * // admin.url: https://acme-admin.up.railway.app
 * ```
 *
 * :::caution[Changing `service` replaces the domain]
 * A new domain is created on the new Service, and the old one is deleted.
 * `targetPort` and `subdomain` change in place.
 * :::
 *
 * @resource
 * @product Networking
 */
export const ServiceDomain = Resource<ServiceDomain>("Railway.ServiceDomain");

/** A `ServiceDomain` was given no Service to attach to. */
export class ServiceDomainTargetMissing extends Data.TaggedError(
  "Railway.ServiceDomainTargetMissing",
)<{
  message: string;
}> {}

const serviceOf = (value: unknown): ServiceDomainService | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const { serviceId, projectId, environmentId } = value as Partial<ServiceDomainService>;
  return typeof serviceId === "string" &&
    typeof projectId === "string" &&
    typeof environmentId === "string"
    ? { serviceId, projectId, environmentId }
    : undefined;
};

const toAttributes = (
  record: ServiceDomainRecord,
  service: ServiceDomainService,
): ServiceDomain["Attributes"] => ({
  domainId: record.id,
  domain: record.domain,
  url: record.url,
  targetPort: record.targetPort,
  serviceId: service.serviceId,
  projectId: service.projectId,
  environmentId: service.environmentId,
});

/** The live domain this resource owns: the one it recorded, or the one holding its label. */
const observeOwned = Effect.fn(function* (input: {
  service: ServiceDomainService;
  domainId: string | undefined;
  subdomain: string | undefined;
}) {
  const rows = yield* listServiceDomains(
    input.service.projectId,
    input.service.environmentId,
    input.service.serviceId,
  );
  const label =
    input.subdomain === undefined ? undefined : `${sanitizeRailwayName(input.subdomain)}.`;
  return (
    rows.find((row) => row.id === input.domainId) ??
    (label === undefined ? undefined : rows.find((row) => row.domain.startsWith(label)))
  );
});

export const ServiceDomainProvider = () =>
  Provider.succeed(ServiceDomain, {
    stables: ["domainId", "serviceId", "projectId", "environmentId"],

    diff: Effect.fn(function* ({ news, output }) {
      if (news === undefined || !isResolved(news) || output === undefined) return undefined;
      const service = serviceOf(news.service);
      if (service !== undefined && service.serviceId !== output.serviceId) {
        return { action: "replace" as const };
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const service = output ?? serviceOf(olds?.service);
      if (service === undefined) return undefined;
      const found = yield* observeOwned({
        service,
        domainId: output?.domainId,
        subdomain: olds?.subdomain,
      });
      return found === undefined ? undefined : toAttributes(toRecord(found), service);
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      const service = serviceOf(news.service) ?? output;
      if (service === undefined) {
        return yield* new ServiceDomainTargetMissing({
          message: "ServiceDomain requires a service with its project and environment",
        });
      }
      // Observe: the domain recorded, or one already holding the label
      // (a create whose state was never saved).
      const owned = yield* observeOwned({
        service,
        domainId: output?.domainId,
        subdomain: news.subdomain,
      });
      // Ensure and sync: `null` creates a domain rather than taking the
      // Service's own; the label and the port are then set in place.
      const record = yield* ensureServiceDomain({
        ...service,
        domainId: owned?.id ?? null,
        subdomain: news.subdomain,
        targetPort: news.targetPort,
      });
      return toAttributes(record, service);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* deleteOwnedServiceDomain({
        projectId: output.projectId,
        environmentId: output.environmentId,
        serviceId: output.serviceId,
        domainId: output.domainId,
        domain: output.domain,
      });
    }),
  });
