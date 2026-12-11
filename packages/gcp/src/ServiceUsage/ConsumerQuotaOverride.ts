import * as serviceusage from "@distilled.cloud/gcp/unstable/serviceusage_v1beta1";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { GcpEnvironment } from "../Environment.ts";
import { DeleteNotConfirmed } from "../Errors.ts";
import { inLookupProject } from "../internal/Lookup.ts";
import { waitForOperation } from "../Operation.ts";
import type { Providers } from "../Providers.ts";

/**
 * Quota safety checks that can be selectively bypassed via `forceOnly`.
 */
export type QuotaSafetyCheck =
  serviceusage.CreateServicesConsumerQuotaMetricsLimitsConsumerOverridesForceOnlyEnum;

export type ConsumerQuotaOverrideProps = {
  /**
   * Project to apply the consumer quota override in. Defaults to the current
   * GCP project. Changing it replaces the resource.
   */
  project?: string;
  /**
   * Service identifier, such as `compute.googleapis.com` or
   * `places.googleapis.com`. Changing it replaces the resource.
   */
  service: string;
  /**
   * Unencoded quota metric name, such as `compute.googleapis.com/cpus` or
   * `places.googleapis.com/text_search_requests`. Pass the raw metric name —
   * do not URL-encode `/` as `%2F`. Changing it replaces the resource.
   */
  metric: string;
  /**
   * Unencoded quota limit ID, such as `/d/project` or `/project/region`. Pass
   * the raw limit ID — do not URL-encode `/` as `%2F`. Changing it replaces
   * the resource.
   */
  limit: string;
  /**
   * Overriding quota limit value. Must be a nonnegative integer string (such
   * as `"0"` or `"100"`) or `"-1"` for unlimited quota. Updates in place.
   */
  overrideValue: string;
  /**
   * Dimension key-value pairs scoping the override to specific values defined
   * in the limit unit, such as `{ region: "us-central1" }`. Leave unset for a
   * limit-wide override. Changing it replaces the resource.
   */
  dimensions?: Record<string, string>;
  /**
   * Ignore all quota safety checks (such as decreasing below current usage or
   * decreasing by a high percentage) when creating, updating, or deleting the
   * override. Mutually exclusive with `forceOnly`.
   * @default false
   */
  force?: boolean;
  /**
   * Specific quota safety checks to bypass instead of ignoring all checks with
   * `force: true`. Mutually exclusive with `force: true`.
   */
  forceOnly?: QuotaSafetyCheck[];
};

export type ConsumerQuotaOverride = Resource<
  "GCP.ServiceUsage.ConsumerQuotaOverride",
  ConsumerQuotaOverrideProps,
  {
    /**
     * Full server-assigned resource name, e.g.
     * `projects/{projectNumber}/services/{service}/consumerQuotaMetrics/{metric}/limits/{limit}/consumerOverrides/{overrideId}`.
     */
    name: string;
    /** Server-assigned trailing override ID segment. */
    overrideId: string;
    /** Project the quota override applies to. */
    project: string;
    /** Service identifier, such as `compute.googleapis.com`. */
    service: string;
    /** Unencoded quota metric name, such as `compute.googleapis.com/cpus`. */
    metric: string;
    /** Unencoded quota limit ID, such as `/d/project` or `/project/region`. */
    limit: string;
    /** Active overriding quota limit value. */
    overrideValue: string;
    /** Dimension map scoping this override (`{}` when limit-wide). */
    dimensions: Record<string, string>;
    /** Limit unit reported by GCP, such as `1/d/{project}` or `1/{project}/{region}`. */
    unit: string | undefined;
  },
  never,
  Providers,
  ConsumerQuotaOverrideLookup
>;

/**
 * Props for {@link ConsumerQuotaOverride.lookup}: find a consumer quota
 * override this stack doesn't manage by its service, metric, limit, and
 * optional dimensions or override ID, in the ambient project unless `project`
 * names another.
 */
export interface ConsumerQuotaOverrideLookup {
  /**
   * Service identifier, such as `compute.googleapis.com`.
   */
  service: string;
  /**
   * Unencoded quota metric name, such as `compute.googleapis.com/cpus`. Do not
   * URL-encode `/` as `%2F`.
   */
  metric: string;
  /**
   * Unencoded quota limit ID, such as `/d/project` or `/project/region`. Do
   * not URL-encode `/` as `%2F`.
   */
  limit: string;
  /**
   * Dimension key-value pairs scoping the override, such as
   * `{ region: "us-central1" }`. Leave unset to match a limit-wide override
   * (or any dimensions when `overrideId` is provided).
   */
  dimensions?: Record<string, string>;
  /**
   * Server-assigned override ID segment, when known.
   */
  overrideId?: string;
  /**
   * Project the resource lives in.
   * @default the ambient GCP project
   */
  project?: string;
}

/**
 * Configures a Service Usage consumer quota override on a Google Cloud
 * project — the GCP analog of Terraform's
 * `google_service_usage_consumer_quota_override`.
 *
 * Consumer overrides let a project lower its own quota limits (for example, to
 * cap spend on a billable API). They cannot raise quota above the service's
 * default limit, producer overrides, or admin overrides. Pass raw unencoded
 * `metric` and `limit` identifiers (such as `"compute.googleapis.com/cpus"`
 * and `"/project/region"`), not URL-encoded strings.
 *
 * ### Creating a Consumer Quota Override
 * **Example:** Cap a daily API metric
 * ```typescript
 * const dailyCap = yield* GCP.ServiceUsage.ConsumerQuotaOverride("PlacesDailyCap", {
 *   service: "places.googleapis.com",
 *   metric: "places.googleapis.com/text_search_requests",
 *   limit: "/d/project",
 *   overrideValue: "5000",
 *   force: true,
 * });
 * ```
 *
 * **Example:** Override a regional quota dimension
 * ```typescript
 * const regionalCpuCap = yield* GCP.ServiceUsage.ConsumerQuotaOverride("RegionalCpuCap", {
 *   service: "compute.googleapis.com",
 *   metric: "compute.googleapis.com/cpus",
 *   limit: "/project/region",
 *   overrideValue: "16",
 *   dimensions: { region: "us-central1" },
 *   force: true,
 * });
 * ```
 *
 * ### Looking up a Consumer Quota Override
 * `ConsumerQuotaOverride.lookup` references a consumer quota override Alchemy
 * doesn't manage (created in the console or by another stack). It is read
 * during plan/deploy, never created, updated or deleted, and binds like a
 * declared resource.
 *
 * **Example:** Reference an existing consumer quota override
 * ```typescript
 * const existingCap = GCP.ServiceUsage.ConsumerQuotaOverride.lookup({
 *   service: "compute.googleapis.com",
 *   metric: "compute.googleapis.com/cpus",
 *   limit: "/project/region",
 *   dimensions: { region: "us-central1" },
 * });
 * ```
 *
 * @resource
 * @category Service Usage
 */
export const ConsumerQuotaOverride = Resource<ConsumerQuotaOverride>(
  "GCP.ServiceUsage.ConsumerQuotaOverride",
);

export class ConsumerQuotaOverrideNotResolved extends Data.TaggedError(
  "GCP.ServiceUsage.ConsumerQuotaOverrideNotResolved",
)<{
  project: string;
  service: string;
  metric: string;
  limit: string;
}> {}

interface OverrideScope {
  readonly project: string;
  readonly service: string;
  readonly metric: string;
  readonly limit: string;
}

const CONSUMER_OVERRIDE_SEGMENT = /(?:^|\/)consumerOverrides\/([^/]+)$/;

/** @internal */
export const normalizeService = (service: string): string =>
  service.replace(/^services\//, "").replace(/^\/+|\/+$/g, "");

/** @internal */
export const extractOverrideId = (name: string): string | undefined => {
  const trimmed = name.replace(/\/+$/, "");
  const match = CONSUMER_OVERRIDE_SEGMENT.exec(trimmed);
  return match?.[1];
};

/** @internal */
export const normalizeDimensions = (
  dimensions: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> => {
  if (dimensions === undefined) return {};
  const entries = Object.entries(dimensions)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
};

/** @internal */
export const dimensionsEqual = (
  left: Readonly<Record<string, string | undefined>> | undefined,
  right: Readonly<Record<string, string | undefined>> | undefined,
): boolean => {
  const a = normalizeDimensions(left);
  const b = normalizeDimensions(right);
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a[key] === b[key]);
};

// Protobuf3 JSON omits default int64 values (0), so an absent overrideValue on
// a returned QuotaOverride represents "0".
/** @internal */
export const observedOverrideValue = (
  override: Pick<serviceusage.QuotaOverride, "overrideValue">,
): string => override.overrideValue ?? "0";

/** @internal */
export const matchOverride = (
  overrides: readonly serviceusage.QuotaOverride[],
  criteria: {
    readonly overrideId?: string;
    readonly dimensions?: Readonly<Record<string, string | undefined>>;
    readonly exactOverrideId?: boolean;
  },
): serviceusage.QuotaOverride | undefined => {
  const hasId = criteria.overrideId !== undefined && criteria.overrideId.length > 0;
  if (hasId) {
    const byId = overrides.find(
      (item) =>
        extractOverrideId(item.name ?? "") === criteria.overrideId &&
        (criteria.dimensions === undefined ||
          dimensionsEqual(item.dimensions, criteria.dimensions)),
    );
    if (byId !== undefined || criteria.exactOverrideId === true) {
      return byId;
    }
  }
  return overrides.find((item) => dimensionsEqual(item.dimensions, criteria.dimensions));
};

const serviceName = (project: string, service: string) =>
  `projects/${project}/services/${normalizeService(service)}`;

const listOverrides = (scope: OverrideScope) =>
  serviceusage.listServicesConsumerQuotaMetricsLimitsConsumerOverrides
    .pages({
      service: serviceName(scope.project, scope.service),
      metricId: scope.metric,
      limitId: scope.limit,
    })
    .pipe(
      Stream.flatMap((page) => Stream.fromIterable(page.overrides ?? [])),
      Stream.runCollect,
      Effect.map((items) => Array.from(items)),
      Effect.catchTag("NotFound", () => Effect.succeed([] as serviceusage.QuotaOverride[])),
    );

const findOverride = (
  scope: OverrideScope,
  criteria: {
    readonly overrideId?: string;
    readonly dimensions?: Readonly<Record<string, string | undefined>>;
    readonly exactOverrideId?: boolean;
  },
) => listOverrides(scope).pipe(Effect.map((overrides) => matchOverride(overrides, criteria)));

const waitForQuotaOperation = (
  operation: serviceusage.Operation,
  options?: { allowAlreadyExists?: boolean; notFoundOk?: boolean },
) =>
  waitForOperation(operation, (name) => serviceusage.getOperations({ name }), {
    budget: "5 minutes",
  }).pipe(
    Effect.catchIf(
      (error) =>
        (error._tag === "GCP.OperationFailed" &&
          ((options?.allowAlreadyExists === true && error.code === 6) ||
            (options?.notFoundOk === true && error.code === 5))) ||
        (options?.notFoundOk === true && error._tag === "NotFound"),
      () => Effect.succeed(operation),
    ),
  );

const waitForOverride = (
  scope: OverrideScope,
  criteria: {
    readonly overrideId?: string;
    readonly dimensions: Record<string, string>;
    readonly expectedValue?: string;
  },
) =>
  findOverride(scope, {
    overrideId: criteria.overrideId,
    dimensions: criteria.dimensions,
  }).pipe(
    Effect.flatMap((found) =>
      found !== undefined &&
      extractOverrideId(found.name ?? "") !== undefined &&
      (criteria.expectedValue === undefined ||
        observedOverrideValue(found) === criteria.expectedValue)
        ? Effect.succeed(found)
        : Effect.fail(new ConsumerQuotaOverrideNotResolved(scope)),
    ),
    Effect.retry({
      while: (error) => error._tag === "GCP.ServiceUsage.ConsumerQuotaOverrideNotResolved",
      schedule: Schedule.spaced("2 seconds"),
      times: 10,
    }),
  );

const waitUntilGone = (scope: OverrideScope, overrideId: string, resource: string) =>
  findOverride(scope, { overrideId, exactOverrideId: true }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (value) => value === undefined,
      times: 10,
    }),
    Effect.flatMap((value) =>
      value === undefined ? Effect.void : Effect.fail(new DeleteNotConfirmed({ resource })),
    ),
  );

const toAttrs = (
  override: serviceusage.QuotaOverride,
  scope: OverrideScope,
): ConsumerQuotaOverride["Attributes"] | undefined => {
  const name = override.name ?? "";
  const overrideId = extractOverrideId(name);
  if (overrideId === undefined) return undefined;
  return {
    name,
    overrideId,
    project: scope.project,
    service: scope.service,
    metric: override.metric && override.metric.length > 0 ? override.metric : scope.metric,
    limit: scope.limit,
    overrideValue: observedOverrideValue(override),
    dimensions: normalizeDimensions(override.dimensions),
    unit: override.unit,
  };
};

export const ConsumerQuotaOverrideProvider = () =>
  Provider.succeed(ConsumerQuotaOverride, {
    stables: ["name", "overrideId", "project", "service", "metric", "limit", "dimensions"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      const hasPrior = olds !== undefined || output !== undefined;
      const previousProject = olds?.project ?? output?.project;
      const previousService = olds?.service ?? output?.service;
      const previousMetric = olds?.metric ?? output?.metric;
      const previousLimit = olds?.limit ?? output?.limit;
      const previousDimensions = olds?.dimensions ?? output?.dimensions;
      if (
        (previousProject !== undefined &&
          news.project !== undefined &&
          news.project !== previousProject) ||
        (previousService !== undefined &&
          normalizeService(news.service) !== normalizeService(previousService)) ||
        (previousMetric !== undefined && news.metric !== previousMetric) ||
        (previousLimit !== undefined && news.limit !== previousLimit) ||
        (hasPrior && !dimensionsEqual(news.dimensions, previousDimensions))
      ) {
        return { action: "replace" as const, deleteFirst: false };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ service, metric, limit, dimensions, overrideId }) {
      const env = yield* GcpEnvironment.current;
      const project = env.project;
      if (service === undefined || metric === undefined || limit === undefined) {
        return undefined;
      }
      const normalizedService = normalizeService(service);
      const scope: OverrideScope = {
        project,
        service: normalizedService,
        metric,
        limit,
      };
      const existing = yield* findOverride(scope, {
        overrideId,
        dimensions,
        exactOverrideId: true,
      });
      if (existing === undefined) return undefined;
      return toAttrs(existing, scope);
    }, inLookupProject),

    read: Effect.fn(function* ({ olds, output, previous }) {
      const env = yield* GcpEnvironment.current;
      const project = output?.project ?? olds?.project ?? env.project;
      const service = output?.service ?? olds?.service;
      const metric = output?.metric ?? olds?.metric;
      const limit = output?.limit ?? olds?.limit;
      if (service === undefined || metric === undefined || limit === undefined) {
        return undefined;
      }
      const normalizedService = normalizeService(service);
      const scope: OverrideScope = {
        project,
        service: normalizedService,
        metric,
        limit,
      };
      const dimensions = normalizeDimensions(output?.dimensions ?? olds?.dimensions);
      const existing = yield* findOverride(scope, {
        overrideId: output?.overrideId,
        dimensions,
      });
      if (existing === undefined) return undefined;
      const attrs = toAttrs(existing, scope);
      if (attrs === undefined) return undefined;
      // Consumer quota overrides carry no labels: without prior state it may not be ours.
      return output !== undefined ? attrs : unownedUnlessPrevious(attrs, previous, "name");
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      const env = yield* GcpEnvironment.current;
      // Keep the project chosen on create when an explicit `project` prop
      // is later omitted, matching `read` and the stable-property contract.
      const project = news.project ?? output?.project ?? env.project;
      const service = normalizeService(news.service);
      const metric = news.metric;
      const limit = news.limit;
      const dimensions = normalizeDimensions(news.dimensions);
      const scope: OverrideScope = { project, service, metric, limit };
      const force = news.force === true ? true : undefined;

      // Observe
      let current = yield* findOverride(scope, {
        overrideId: output?.overrideId,
        dimensions,
      });

      // Ensure
      if (current === undefined) {
        const operation = yield* serviceusage
          .createServicesConsumerQuotaMetricsLimitsConsumerOverrides({
            service: serviceName(project, service),
            metricId: metric,
            limitId: limit,
            overrideValue: news.overrideValue,
            dimensions: Object.keys(dimensions).length > 0 ? dimensions : undefined,
            force,
            forceOnly: news.forceOnly,
          })
          .pipe(Effect.catchTag("Conflict", () => Effect.undefined));
        if (operation !== undefined) {
          yield* waitForQuotaOperation(operation, { allowAlreadyExists: true });
        }
        current = yield* waitForOverride(scope, { dimensions });
      }

      const overrideId = extractOverrideId(current.name ?? "");
      if (overrideId === undefined) {
        return yield* new ConsumerQuotaOverrideNotResolved(scope);
      }

      // Sync
      if (observedOverrideValue(current) !== news.overrideValue) {
        const operation =
          yield* serviceusage.patchServicesConsumerQuotaMetricsLimitsConsumerOverrides({
            service: serviceName(project, service),
            metricId: metric,
            limitId: limit,
            overrideId,
            overrideValue: news.overrideValue,
            updateMask: "overrideValue",
            force,
            forceOnly: news.forceOnly,
          });
        yield* waitForQuotaOperation(operation);
        current = yield* waitForOverride(scope, {
          overrideId,
          dimensions,
          expectedValue: news.overrideValue,
        });
      }

      const attrs = toAttrs(current, scope);
      if (attrs === undefined) {
        return yield* new ConsumerQuotaOverrideNotResolved(scope);
      }
      return attrs;
    }),

    delete: Effect.fn(function* ({ olds, output, force }) {
      const service = normalizeService(output.service);
      const scope: OverrideScope = {
        project: output.project,
        service,
        metric: output.metric,
        limit: output.limit,
      };
      const deleteForce = force === true || olds?.force === true ? true : undefined;
      const deleteForceOnly = force === true ? undefined : olds?.forceOnly;
      const operation = yield* serviceusage
        .deleteServicesConsumerQuotaMetricsLimitsConsumerOverrides({
          service: serviceName(output.project, service),
          metricId: output.metric,
          limitId: output.limit,
          overrideId: output.overrideId,
          force: deleteForce,
          forceOnly: deleteForceOnly,
        })
        .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
      if (operation !== undefined) {
        yield* waitForQuotaOperation(operation, { notFoundOk: true });
      }
      yield* waitUntilGone(scope, output.overrideId, output.name);
    }),
  });
