import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { observedTags, syncTags, unlessSpaceGone } from "./common.ts";

export interface SloProps {
  /**
   * ID of the space the SLO lives in. Changing the space replaces the SLO.
   */
  spaceId: string;
  /**
   * Name of the SLO, unique within its space.
   * @default a generated physical name
   */
  sloName?: string;
  /**
   * A human-readable description of the SLO.
   */
  description?: string;
  /**
   * The service the SLO measures, by the attributes its telemetry carries:
   * the service name and, optionally, its namespace, cloud provider,
   * account, Region and deployment environment.
   */
  serviceAttributes: omni.SloServiceAttributes;
  /**
   * The service level indicator. `events` counts good (or bad) events
   * against a total; `periods` judges each period of a query's result
   * against a threshold. A query's expression must use the `$__interval`
   * variable as its range. Changing the SLI starts a new revision, which
   * restarts the window totals.
   */
  sli: omni.Sli;
  /**
   * The reliability target (a percentage), the time window it is measured
   * over (rolling days, or a calendar week or month), and the share of the
   * error budget that puts the SLO in `WARNING`.
   */
  objective: omni.SloObjective;
  /**
   * Tags to apply to the SLO. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Slo extends Resource<
  "AWS.CloudWatchOmni.Slo",
  SloProps,
  {
    /**
     * Service-generated ID of the SLO.
     */
    sloId: string;
    /**
     * ARN of the SLO.
     */
    sloArn: string;
    /**
     * Name of the SLO.
     */
    sloName: string;
    /**
     * ID of the space the SLO lives in.
     */
    spaceId: string;
  },
  never,
  Providers,
  SloLookup
> {}

/**
 * Props for {@link Slo.lookup}: find an SLO this stack doesn't manage, in
 * the ambient account and region.
 */
export interface SloLookup {
  /** The ID of the space the SLO lives in. */
  spaceId: string;
  /** The name of the existing SLO. */
  sloName: string;
}

/**
 * A CloudWatch Omni service level objective (SLO): a reliability target for
 * one service over a time window, measured by a query over the telemetry in
 * a space.
 *
 * ### Creating SLOs
 * **Example:** An availability SLO counting good requests against all requests
 * ```typescript
 * import * as CloudWatchOmni from "@alchemy.run/aws/CloudWatchOmni";
 *
 * const availability = yield* CloudWatchOmni.Slo("CheckoutAvailability", {
 *   spaceId,
 *   description: "99.9% of checkout requests succeed",
 *   serviceAttributes: {
 *     serviceName: "checkout",
 *     deploymentEnvironmentName: "production",
 *   },
 *   sli: {
 *     events: {
 *       good: {
 *         language: "PROMQL",
 *         expression: 'sum(rate(http_server_requests_total{service="checkout",status!~"5.."}[$__interval]))',
 *       },
 *       total: {
 *         language: "PROMQL",
 *         expression: 'sum(rate(http_server_requests_total{service="checkout"}[$__interval]))',
 *       },
 *     },
 *   },
 *   objective: {
 *     target: 99.9,
 *     timeWindow: { rolling: { days: 30 } },
 *   },
 * });
 * ```
 *
 * **Example:** A latency SLO judged period by period
 * ```typescript
 * const latency = yield* CloudWatchOmni.Slo("CheckoutLatency", {
 *   spaceId,
 *   serviceAttributes: { serviceName: "checkout" },
 *   sli: {
 *     periods: {
 *       periodMinutes: 5,
 *       query: {
 *         language: "PROMQL",
 *         expression:
 *           'histogram_quantile(0.99, sum(rate(http_server_duration_bucket{service="checkout"}[$__interval])) by (le))',
 *       },
 *       good: { comparator: "LTE", threshold: 0.5 },
 *     },
 *   },
 *   objective: {
 *     target: 99,
 *     warningBudgetConsumedRatio: 0.8,
 *     timeWindow: { calendar: { unit: "MONTH", timeZone: "UTC" } },
 *   },
 * });
 * ```
 *
 * ### Reading an SLO at Runtime
 * **Example:** Read the current error budget from a Lambda function
 * ```typescript
 * // init — bind the operation to the SLO
 * const getReport = yield* CloudWatchOmni.BatchGetOmniSloReport(availability);
 *
 * // runtime — the SLO's space and ID are injected automatically
 * const { reports } = yield* getReport({ burnRate: { windowMinutes: 60 } });
 * yield* Effect.log(reports[0]?.errorBudgetConsumedRatio);
 * ```
 *
 * ### Looking up an existing SLO
 * `Slo.lookup` references an SLO Alchemy doesn't manage (created in the
 * console or by another stack), found by `spaceId` and `sloName`. It is read
 * during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing SLO
 * ```typescript
 * const existing = AWS.CloudWatchOmni.Slo.lookup({ spaceId, sloName: "checkout-availability" });
 * ```
 *
 * @resource
 */
export const Slo = Resource<Slo>("AWS.CloudWatchOmni.Slo");

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether every field `desired` defines deep-equals the same field of
 * `observed`. Fields only the service fills in are ignored, so a reconcile
 * whose desired state already matches the cloud makes no update call.
 */
const subsetMatches = (desired: unknown, observed: unknown): boolean => {
  if (desired === undefined) return true;
  if (Array.isArray(desired)) {
    return (
      Array.isArray(observed) &&
      observed.length === desired.length &&
      desired.every((item, index) => subsetMatches(item, observed[index]))
    );
  }
  if (isPlainObject(desired)) {
    return (
      isPlainObject(observed) &&
      Object.entries(desired).every(([key, value]) => subsetMatches(value, observed[key]))
    );
  }
  return desired === observed;
};

export const SloProvider = () =>
  Provider.effect(
    Slo,
    Effect.gen(function* () {
      const createSloName = Effect.fn(function* (id: string, props: Pick<SloProps, "sloName">) {
        return props.sloName ?? (yield* createPhysicalName({ id, maxLength: 127 }));
      });

      const getSlo = (spaceId: string, sloId: string) =>
        unlessSpaceGone(
          spaceId,
          omni.getOmniSlo({ spaceId, sloId }).pipe(
            Effect.map((r): omni.OmniSlo | undefined => r.slo),
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          ),
        );

      // An SLO's ID is generated by the service, so without one it is found
      // by its name, which is unique within the space.
      const findByName = (spaceId: string, sloName: string) =>
        unlessSpaceGone(
          spaceId,
          omni.listOmniSlos.items({ spaceId, filterCriteria: { names: [sloName] } }).pipe(
            Stream.filter((summary) => summary.name === sloName),
            Stream.runHead,
            Effect.map((found) => (found._tag === "Some" ? found.value.sloId : undefined)),
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          ),
        );

      const observe = Effect.fn(function* (
        spaceId: string,
        sloName: string,
        sloId: string | undefined,
      ) {
        const id = sloId ?? (yield* findByName(spaceId, sloName));
        return id === undefined ? undefined : yield* getSlo(spaceId, id);
      });

      const attributes = (slo: omni.OmniSlo) => ({
        sloId: slo.sloId,
        sloArn: slo.sloArn,
        sloName: slo.name,
        spaceId: slo.spaceId,
      });

      return Slo.Provider.of({
        stables: ["sloId", "sloArn", "spaceId"],
        list: () =>
          omni.listSpaces.items({}).pipe(
            Stream.flatMap((space) => omni.listOmniSlos.items({ spaceId: space.spaceId })),
            Stream.map((summary) => ({
              sloId: summary.sloId,
              sloArn: summary.sloArn,
              sloName: summary.name,
              spaceId: summary.spaceId,
            })),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
            Effect.catchTag("ResourceNotFoundException", () => Effect.succeed([])),
          ),
        lookup: Effect.fn(function* ({ spaceId, sloName }) {
          const found = yield* observe(spaceId, sloName, undefined);
          return found === undefined ? undefined : attributes(found);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const spaceId = output?.spaceId ?? olds?.spaceId;
          if (spaceId === undefined) return undefined;
          const sloName = output?.sloName ?? (yield* createSloName(id, olds ?? {}));
          const found = yield* observe(spaceId, sloName, output?.sloId);
          if (found === undefined) return undefined;
          const attrs = attributes(found);
          const tags = yield* observedTags(found.sloArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news) || olds === undefined) return undefined;
          // An SLO cannot move between spaces.
          if (olds.spaceId !== news.spaceId) {
            return { action: "replace" } as const;
          }
          // fall through: engine default update logic for mutable fields
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const sloName = news.sloName ?? output?.sloName ?? (yield* createSloName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };
          const desired = {
            name: sloName,
            description: news.description,
            serviceAttributes: news.serviceAttributes,
            sli: news.sli,
            objective: news.objective,
          };

          // 1. OBSERVE — `output` only caches the ID; the SLO may be gone.
          let live = yield* observe(
            news.spaceId,
            sloName,
            output?.spaceId === news.spaceId ? output.sloId : undefined,
          );

          if (live === undefined) {
            // 2. ENSURE — a concurrent create of the same name surfaces as
            //    ConflictException; re-observe by name and fall through.
            live = yield* omni
              .createOmniSlo({ spaceId: news.spaceId, ...desired, tags: desiredTags })
              .pipe(
                Effect.map((r): omni.OmniSlo | undefined => r.slo),
                Effect.catchTag("ConflictException", () =>
                  observe(news.spaceId, sloName, undefined),
                ),
              );
            if (live === undefined) {
              return yield* new omni.ResourceNotFoundException({
                message: `SLO '${sloName}' was not found in space '${news.spaceId}' after it was created`,
              });
            }
          }

          // 3. SYNC — each block the SLO was given, against observed state.
          //    A block that is sent replaces that block whole, and a changed
          //    SLI restarts the window totals, so only changed blocks are sent.
          const observedState = {
            name: live.name,
            description: live.description ?? "",
            serviceAttributes: live.serviceAttributes,
            sli: live.sli,
            objective: live.objective,
          };
          const changed = {
            name: observedState.name !== desired.name,
            description: observedState.description !== (desired.description ?? ""),
            serviceAttributes: !subsetMatches(
              desired.serviceAttributes,
              observedState.serviceAttributes,
            ),
            sli: !subsetMatches(desired.sli, observedState.sli),
            objective: !subsetMatches(desired.objective, observedState.objective),
          };
          if (Object.values(changed).some(Boolean)) {
            yield* omni.updateOmniSlo({
              spaceId: live.spaceId,
              sloId: live.sloId,
              name: changed.name ? desired.name : undefined,
              description: changed.description ? (desired.description ?? "") : undefined,
              serviceAttributes: changed.serviceAttributes ? desired.serviceAttributes : undefined,
              sli: changed.sli ? desired.sli : undefined,
              objective: changed.objective ? desired.objective : undefined,
            });
            live = (yield* getSlo(live.spaceId, live.sloId)) ?? live;
          }

          // 3b. SYNC TAGS — against observed cloud tags, so adoption converges.
          yield* syncTags(live.sloArn, desiredTags);

          yield* session.note(live.sloId);
          return attributes(live);
        }),
        delete: Effect.fn(function* ({ output }) {
          // Deleting an SLO that is already gone succeeds. An SLO that
          // alerts still reference is refused with ConflictException.
          // An SLO whose space is gone went with it.
          yield* unlessSpaceGone(
            output.spaceId,
            omni.deleteOmniSlo({ spaceId: output.spaceId, sloId: output.sloId }),
          );
        }),
      });
    }),
  );
