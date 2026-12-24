import {
  metersCreate,
  metersGet,
  metersGetExternal,
  metersList,
  metersUpdate,
  type Meter as PolarMeter,
} from "@distilled.cloud/polar";
import { Unowned } from "alchemy/AdoptPolicy";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { collectAll, findOwned, jsonEqual } from "./internal/Owned.ts";
import {
  desiredMetadata,
  hasAlchemyMetadata,
  isAlchemyOwned,
  metadataChanged,
  userMetadata,
} from "./Metadata.ts";
import type { Providers } from "./Providers.ts";

/** A comparison on one property of an ingested event. */
export interface MeterFilterClause {
  /**
   * The event property to compare: `name`, `timestamp`, or a key of the
   * event's `metadata`.
   */
  property: string;
  /** How the property compares to `value`. */
  operator: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "like" | "not_like";
  /** The value to compare against. */
  value: string | number | boolean;
}

/** Which ingested events a meter counts. Clauses can nest. */
export interface MeterFilter {
  /** Whether every clause (`and`) or any clause (`or`) must match. */
  conjunction: "and" | "or";
  /** The comparisons, or nested filters, to combine. */
  clauses: Array<MeterFilterClause | MeterFilter>;
}

/**
 * How a meter turns matching events into a quantity: one unit per event
 * (`count`), or the sum, maximum, minimum, or average of a numeric metadata
 * property. Polar rejects new `unique` aggregations.
 */
export type MeterAggregation =
  | { func: "count" }
  | { func: "sum" | "max" | "min" | "avg"; property: string };

/**
 * A meter's aggregation as Polar reports it. Meters made before Polar
 * dropped `unique` aggregations can still have one.
 */
export type ObservedMeterAggregation = MeterAggregation | { func: "unique"; property: string };

export interface MeterProps {
  /**
   * Display name of the meter, shown on invoices and in the customer
   * portal. If omitted, a unique name is generated from the stack, stage,
   * and logical id.
   */
  name?: string;
  /** Which ingested events the meter counts. */
  filter: MeterFilter;
  /** How the meter turns matching events into a quantity. */
  aggregation: MeterAggregation;
  /**
   * The unit shown with the meter's quantities. `custom` uses
   * {@link customLabel} and {@link customMultiplier}.
   * @default "scalar"
   */
  unit?: "scalar" | "token" | "custom";
  /** Label for a `custom` unit, e.g. `"GB"`. */
  customLabel?: string;
  /** Multiplier applied to quantities for display with a `custom` unit. */
  customMultiplier?: number;
  /**
   * An id from your own system, unique among the organization's meters.
   * Look the meter up by it with `Meter.lookup({ externalId })`.
   */
  externalId?: string;
  /**
   * User-defined metadata. Alchemy ownership keys (`alchemy_stack` /
   * `alchemy_stage` / `alchemy_id`) are merged in automatically.
   */
  metadata?: Record<string, string>;
}

export type Meter = Resource<
  "Polar.Meter",
  MeterProps,
  {
    /** Polar meter id. */
    id: string;
    /** Display name of the meter. */
    name: string;
    /** Which ingested events the meter counts. */
    filter: MeterFilter;
    /** How the meter turns matching events into a quantity. */
    aggregation: ObservedMeterAggregation;
    /** The unit shown with the meter's quantities. */
    unit: "scalar" | "token" | "custom";
    /** Label for a `custom` unit, if set. */
    customLabel: string | undefined;
    /** Multiplier for a `custom` unit, if set. */
    customMultiplier: number | undefined;
    /** The external id, if set. */
    externalId: string | undefined;
    /** User-defined metadata (Alchemy ownership keys stripped). */
    metadata: Record<string, string>;
    /** Organization the meter belongs to. */
    organizationId: string;
    /** ISO timestamp when the meter was created. */
    createdAt: string;
  },
  never,
  Providers,
  MeterLookup
>;

/** Props for {@link Meter.lookup}: find a meter this stack doesn't manage. */
export type MeterLookup =
  | {
      /** Polar meter id. */
      id: string;
    }
  | {
      /** The meter's external id. */
      externalId: string;
    };

/**
 * A Polar Meter — turns the events you ingest into a billable quantity.
 * Usage-based prices on a {@link Product} and meter-credit benefits point at
 * a meter.
 *
 * Every field updates in place. Polar can't delete a meter, so destroying
 * it archives it, and deploying the same logical id again restores the
 * archived meter instead of creating another.
 *
 * @see https://polar.sh/docs/features/usage-based-billing/meters
 *
 * ### Counting events
 * **Example:** One unit per API call
 * ```typescript
 * const apiCalls = yield* Polar.Meter("ApiCalls", {
 *   name: "API calls",
 *   filter: {
 *     conjunction: "and",
 *     clauses: [{ property: "name", operator: "eq", value: "api_call" }],
 *   },
 *   aggregation: { func: "count" },
 * });
 * ```
 *
 * ### Summing a property
 * **Example:** LLM tokens from event metadata
 * ```typescript
 * const tokens = yield* Polar.Meter("Tokens", {
 *   name: "Tokens",
 *   unit: "token",
 *   filter: {
 *     conjunction: "and",
 *     clauses: [{ property: "name", operator: "eq", value: "llm_completion" }],
 *   },
 *   aggregation: { func: "sum", property: "total_tokens" },
 * });
 * ```
 *
 * **Example:** Gigabytes stored, with a custom unit
 * ```typescript
 * const storage = yield* Polar.Meter("Storage", {
 *   filter: {
 *     conjunction: "and",
 *     clauses: [{ property: "name", operator: "eq", value: "storage_snapshot" }],
 *   },
 *   aggregation: { func: "max", property: "bytes" },
 *   unit: "custom",
 *   customLabel: "GB",
 *   customMultiplier: 1_000_000_000,
 * });
 * ```
 *
 * ### Looking up an existing meter
 * **Example:** Reference a meter created in the dashboard
 * ```typescript
 * const meter = Polar.Meter.lookup({ externalId: "api-calls" });
 * ```
 *
 * @resource
 * @product Meter
 */
export const Meter = Resource<Meter>("Polar.Meter");

const NAME_MAX_LENGTH = 100;

const toAggregation = (aggregation: PolarMeter["aggregation"]): ObservedMeterAggregation => {
  const func = aggregation.func ?? "count";
  if (func === "count") return { func: "count" };
  const property = "property" in aggregation ? aggregation.property : "";
  if (func === "unique") return { func: "unique", property };
  return { func: func as "sum" | "max" | "min" | "avg", property };
};

const toAttrs = (meter: PolarMeter) => ({
  id: meter.id,
  name: meter.name,
  filter: meter.filter as MeterFilter,
  aggregation: toAggregation(meter.aggregation),
  unit: meter.unit,
  customLabel: meter.custom_label ?? undefined,
  customMultiplier: meter.custom_multiplier ?? undefined,
  externalId: meter.external_id ?? undefined,
  metadata: userMetadata(meter.metadata),
  organizationId: meter.organization_id,
  createdAt: meter.created_at,
});

const getById = (id: string) =>
  metersGet({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const isArchived = (meter: PolarMeter) => meter.archived_at != null;

/** The live meter by id, else this stack's meter by ownership metadata, archived or not. */
const observe = Effect.fn(function* (
  logicalId: string,
  instanceId: string,
  id: string | undefined,
) {
  if (id !== undefined) {
    const byId = yield* getById(id);
    if (byId !== undefined) return byId;
  }
  return yield* findOwned(metersList.items({ limit: 100 }), logicalId, instanceId, isArchived);
});

export const MeterProvider = () =>
  Provider.succeed(Meter, {
    stables: ["id", "organizationId", "createdAt"],

    lookup: Effect.fn(function* (props) {
      const meter =
        "id" in props
          ? yield* getById(props.id)
          : yield* metersGetExternal({ external_id: props.externalId }).pipe(
              Effect.catchTag("NotFound", () => Effect.undefined),
            );
      return meter === undefined ? undefined : toAttrs(meter);
    }),

    read: Effect.fn(function* ({ id, instanceId, output }) {
      const meter = yield* observe(id, instanceId, output?.id);
      // An archived meter is a destroyed one.
      if (meter === undefined || isArchived(meter)) return undefined;
      const attrs = toAttrs(meter);
      return (yield* hasAlchemyMetadata(id, meter.metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const meters = yield* collectAll(metersList.items({ limit: 100, is_archived: false }));
      return meters.filter((meter) => isAlchemyOwned(meter.metadata)).map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
      const name =
        news.name ??
        output?.name ??
        (yield* createPhysicalName({ id, maxLength: NAME_MAX_LENGTH }));
      const metadata = yield* desiredMetadata(id, instanceId, news.metadata);
      const unit = news.unit ?? "scalar";

      let meter = yield* observe(id, instanceId, output?.id);
      if (meter === undefined) {
        meter = yield* metersCreate({
          name,
          filter: news.filter,
          aggregation: news.aggregation,
          unit,
          ...(news.customLabel !== undefined ? { custom_label: news.customLabel } : {}),
          ...(news.customMultiplier !== undefined
            ? { custom_multiplier: news.customMultiplier }
            : {}),
          ...(news.externalId !== undefined ? { external_id: news.externalId } : {}),
          metadata,
        });
      }

      const archived = isArchived(meter);
      const nameChanged = meter.name !== name;
      const filterChanged = !jsonEqual(meter.filter, news.filter);
      const aggregationChanged = !jsonEqual(toAggregation(meter.aggregation), news.aggregation);
      const unitChanged = meter.unit !== unit;
      const labelChanged = (meter.custom_label ?? undefined) !== news.customLabel;
      const multiplierChanged = (meter.custom_multiplier ?? undefined) !== news.customMultiplier;
      const externalIdChanged = (meter.external_id ?? undefined) !== news.externalId;
      const metaChanged = metadataChanged(meter.metadata, metadata);

      if (
        !archived &&
        !nameChanged &&
        !filterChanged &&
        !aggregationChanged &&
        !unitChanged &&
        !labelChanged &&
        !multiplierChanged &&
        !externalIdChanged &&
        !metaChanged
      ) {
        return toAttrs(meter);
      }

      const updated = yield* metersUpdate({
        id: meter.id,
        ...(archived ? { is_archived: false } : {}),
        ...(nameChanged ? { name } : {}),
        ...(filterChanged ? { filter: news.filter } : {}),
        ...(aggregationChanged ? { aggregation: news.aggregation } : {}),
        ...(unitChanged ? { unit } : {}),
        ...(labelChanged ? { custom_label: news.customLabel ?? null } : {}),
        ...(multiplierChanged ? { custom_multiplier: news.customMultiplier ?? null } : {}),
        ...(externalIdChanged ? { external_id: news.externalId ?? null } : {}),
        ...(metaChanged ? { metadata } : {}),
      });
      return toAttrs(updated);
    }),

    delete: Effect.fn(function* ({ output }) {
      const meter = yield* getById(output.id);
      if (meter === undefined || isArchived(meter)) return;
      yield* metersUpdate({ id: output.id, is_archived: true }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
