import {
  productsCreate,
  productsDelete,
  productsGet,
  productsList,
  productsUpdate,
  productsUpdateBenefits,
  type Product as PolarProduct,
  type ProductCreate,
  type ProductPrice as PolarProductPrice,
  type ProductsUpdateRequestPricesItem,
} from "@distilled.cloud/polar";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { collectAll, findOwned, jsonEqual } from "./internal/Owned.ts";
import {
  desiredMetadata,
  hasAlchemyMetadata,
  isAlchemyOwned,
  metadataChanged,
  userMetadata,
} from "./Metadata.ts";
import type { Providers } from "./Providers.ts";

/** A billing or trial interval. */
export type Interval = "day" | "week" | "month" | "year";

/** How tax applies to a price: added on top, included, or by the buyer's location. */
export type TaxBehavior = "location" | "inclusive" | "exclusive";

/** Price tiers for seat-based, unit-based, and metered-tiers prices. */
export interface PriceTiers {
  /**
   * `volume` charges every unit at the tier the total falls in;
   * `graduated` charges each tier's units at that tier's price.
   */
  type: "volume" | "graduated";
  /** The tiers, in ascending order of `bound`; the last has no bound. */
  tiers: Array<{
    /** Upper bound (inclusive) of the tier, in units. Omit on the last tier. */
    bound?: number;
    /** Price per unit in the tier, in cents (may be fractional). */
    unitAmount: number | string;
  }>;
}

interface PriceBase {
  /**
   * Three-letter currency code. A product can have one price per currency.
   * @default "usd"
   */
  priceCurrency?: string;
  /** How tax applies; the organization's default if omitted. */
  taxBehavior?: TaxBehavior;
}

/** A price on a {@link Product}. Prices are immutable: changing one archives it and adds a new one. */
export type ProductPrice =
  /** A fixed amount, in cents. */
  | (PriceBase & { amountType: "fixed"; priceAmount: number })
  /** Pay what you want, within bounds, in cents. */
  | (PriceBase & {
      amountType: "custom";
      minimumAmount?: number;
      maximumAmount?: number;
      presetAmount?: number;
    })
  /** A price per seat, by tier. */
  | (PriceBase & { amountType: "seat_based"; tiers: PriceTiers; minimumUnits?: number })
  /** A price per unit bought at checkout, by tier. */
  | (PriceBase & { amountType: "unit_based"; tiers: PriceTiers; minimumUnits?: number })
  /** A price per unit of a {@link Meter}, billed in arrears. */
  | (PriceBase & {
      amountType: "metered_unit";
      meterId: string;
      /** Price per unit, in cents (may be fractional, e.g. `"0.05"`). */
      unitAmount: number | string;
      /** Maximum charged per period, in cents. */
      capAmount?: number;
    })
  /** A tiered price per unit of a {@link Meter}, billed in arrears. */
  | (PriceBase & {
      amountType: "metered_tiers";
      meterId: string;
      tiers: PriceTiers;
      capAmount?: number;
    });

/** A custom field shown on the product's checkout. */
export interface AttachedCustomField {
  /** The {@link CustomField} id. */
  customFieldId: string;
  /** Whether the buyer must fill it in. */
  required: boolean;
}

export interface ProductProps {
  /**
   * Display name of the product. If omitted, a unique name is generated
   * from the stack, stage, and logical id.
   */
  name?: string;
  /** Description shown on the checkout page (Markdown). */
  description?: string;
  /**
   * How often a subscription renews. Omit for a one-time purchase. Changing
   * it, or switching between one-time and recurring, replaces the product.
   */
  recurringInterval?: Interval;
  /**
   * Number of intervals between renewals, e.g. `3` with `month` for
   * quarterly. Changing it replaces the product.
   * @default 1
   */
  recurringIntervalCount?: number;
  /** The product's prices: at least one, at most one per currency and type. */
  prices: ProductPrice[];
  /** Ids of the {@link Benefit}s customers get when they buy the product. */
  benefits?: string[];
  /**
   * Whether the product shows on your storefront (`public`), can be sold
   * only by link (`private`), or isn't for sale yet (`draft`).
   * @default "public"
   */
  visibility?: "public" | "private" | "draft";
  /** Free trial length unit for a recurring product. */
  trialInterval?: Interval;
  /** Number of trial intervals. */
  trialIntervalCount?: number;
  /** Whether a trial requires a payment method up front. */
  trialPaymentSetupRequired?: boolean;
  /** Custom fields to collect at checkout. */
  attachedCustomFields?: AttachedCustomField[];
  /** Ids of uploaded `product_media` files shown on the checkout page. */
  medias?: string[];
  /** An id from your own system, unique among the organization's products. */
  externalId?: string;
  /**
   * User-defined metadata. Alchemy ownership keys (`alchemy_stack` /
   * `alchemy_stage` / `alchemy_id`) are merged in automatically.
   */
  metadata?: Record<string, string>;
}

/** A price as Polar reports it, with camelCase keys. */
export interface ProductPriceAttributes {
  /** Polar price id. */
  id: string;
  /** The price type. */
  amountType: ProductPrice["amountType"];
  /** Three-letter currency code. */
  priceCurrency: string;
  /** Every other field Polar reports for the price type, camelCased. */
  [key: string]: unknown;
}

export type Product = Resource<
  "Polar.Product",
  ProductProps,
  {
    /** Polar product id. */
    id: string;
    /** Display name of the product. */
    name: string;
    /** Description, if set. */
    description: string | undefined;
    /** Renewal interval, or `undefined` for a one-time product. */
    recurringInterval: Interval | undefined;
    /** Number of intervals between renewals, if recurring. */
    recurringIntervalCount: number | undefined;
    /** Whether the product is a subscription. */
    isRecurring: boolean;
    /** The product's current (unarchived) prices. */
    prices: ProductPriceAttributes[];
    /** Ids of the benefits the product grants. */
    benefits: string[];
    /** Storefront visibility. */
    visibility: "public" | "private" | "draft";
    /** The external id, if set. */
    externalId: string | undefined;
    /** User-defined metadata (Alchemy ownership keys stripped). */
    metadata: Record<string, string>;
    /** Organization the product belongs to. */
    organizationId: string;
    /** ISO timestamp when the product was created. */
    createdAt: string;
  },
  never,
  Providers,
  ProductLookup
>;

/** Props for {@link Product.lookup}: find a product this stack doesn't manage. */
export type ProductLookup =
  | {
      /** Polar product id. */
      id: string;
    }
  | {
      /** The product's external id. */
      externalId: string;
    };

/**
 * A Polar Product — something customers buy once or subscribe to, with its
 * prices and the {@link Benefit}s it grants. Polar is the merchant of
 * record, so tax and payouts are handled for you.
 *
 * Prices are immutable in Polar: changing a price archives it and adds a
 * new one, so existing subscribers keep the old price. Changing
 * `recurringInterval` or `recurringIntervalCount` replaces the product.
 * Destroying a product deletes it, or archives it when it has orders or
 * subscriptions.
 *
 * @see https://polar.sh/docs/features/products
 *
 * ### Subscriptions
 * **Example:** A monthly plan
 * ```typescript
 * const pro = yield* Polar.Product("Pro", {
 *   name: "Pro",
 *   description: "Everything in Free, plus SSO",
 *   recurringInterval: "month",
 *   prices: [{ amountType: "fixed", priceAmount: 2000 }],
 * });
 * ```
 *
 * **Example:** Monthly and yearly plans with a 14-day trial
 * ```typescript
 * const monthly = yield* Polar.Product("ProMonthly", {
 *   name: "Pro (monthly)",
 *   recurringInterval: "month",
 *   prices: [{ amountType: "fixed", priceAmount: 2000 }],
 *   trialInterval: "day",
 *   trialIntervalCount: 14,
 * });
 * const yearly = yield* Polar.Product("ProYearly", {
 *   name: "Pro (yearly)",
 *   recurringInterval: "year",
 *   prices: [{ amountType: "fixed", priceAmount: 20000 }],
 * });
 * ```
 *
 * ### Granting benefits
 * **Example:** A plan that unlocks a feature flag
 * ```typescript
 * const sso = yield* Polar.Benefit("Sso", {
 *   type: "feature_flag",
 *   description: "Single sign-on",
 * });
 * const team = yield* Polar.Product("Team", {
 *   recurringInterval: "month",
 *   prices: [{ amountType: "fixed", priceAmount: 5000 }],
 *   benefits: [sso.id],
 * });
 * ```
 *
 * ### Usage-based billing
 * **Example:** A base fee plus a price per API call
 * ```typescript
 * const apiCalls = yield* Polar.Meter("ApiCalls", {
 *   filter: {
 *     conjunction: "and",
 *     clauses: [{ property: "name", operator: "eq", value: "api_call" }],
 *   },
 *   aggregation: { func: "count" },
 * });
 * const api = yield* Polar.Product("Api", {
 *   recurringInterval: "month",
 *   prices: [
 *     { amountType: "fixed", priceAmount: 1000 },
 *     { amountType: "metered_unit", meterId: apiCalls.id, unitAmount: "0.5" },
 *   ],
 * });
 * ```
 *
 * ### Seats and one-time purchases
 * **Example:** Per-seat pricing with volume tiers
 * ```typescript
 * const seats = yield* Polar.Product("Seats", {
 *   recurringInterval: "month",
 *   prices: [
 *     {
 *       amountType: "seat_based",
 *       tiers: {
 *         type: "volume",
 *         tiers: [{ bound: 10, unitAmount: 1000 }, { unitAmount: 800 }],
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * **Example:** Pay what you want, one time
 * ```typescript
 * const tip = yield* Polar.Product("Tip", {
 *   prices: [{ amountType: "custom", minimumAmount: 500, presetAmount: 1000 }],
 * });
 * ```
 *
 * ### Looking up an existing product
 * **Example:** Sell a product created in the dashboard
 * ```typescript
 * const product = Polar.Product.lookup({ externalId: "pro" });
 * ```
 *
 * @resource
 * @product Product
 */
export const Product = Resource<Product>("Polar.Product");

// Polar rejects product names over 64 characters.
const NAME_MAX_LENGTH = 64;

const camelize = (key: string) => key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

const PRICE_META_KEYS = new Set([
  "created_at",
  "modified_at",
  "source",
  "is_archived",
  "product_id",
  "meter",
]);

const toPriceAttrs = (price: PolarProductPrice): ProductPriceAttributes =>
  Object.fromEntries(
    Object.entries(price)
      .filter(([key]) => !PRICE_META_KEYS.has(key))
      .map(([key, value]) => [camelize(key), value]),
  ) as unknown as ProductPriceAttributes;

const tiersBody = (tiers: PriceTiers) => ({
  type: tiers.type,
  tiers: tiers.tiers.map((tier) => ({
    bound: tier.bound ?? null,
    unit_amount: tier.unitAmount,
  })),
});

/** The create body Polar expects for a price. */
const priceBody = (price: ProductPrice): Record<string, unknown> => {
  const base = {
    amount_type: price.amountType,
    price_currency: price.priceCurrency ?? "usd",
    ...(price.taxBehavior !== undefined ? { tax_behavior: price.taxBehavior } : {}),
  };
  switch (price.amountType) {
    case "fixed":
      return { ...base, price_amount: price.priceAmount };
    case "custom":
      return {
        ...base,
        ...(price.minimumAmount !== undefined ? { minimum_amount: price.minimumAmount } : {}),
        ...(price.maximumAmount !== undefined ? { maximum_amount: price.maximumAmount } : {}),
        ...(price.presetAmount !== undefined ? { preset_amount: price.presetAmount } : {}),
      };
    case "seat_based":
    case "unit_based":
      return {
        ...base,
        tiers: tiersBody(price.tiers),
        ...(price.minimumUnits !== undefined ? { minimum_units: price.minimumUnits } : {}),
      };
    case "metered_unit":
      return {
        ...base,
        meter_id: price.meterId,
        unit_amount: price.unitAmount,
        ...(price.capAmount !== undefined ? { cap_amount: price.capAmount } : {}),
      };
    case "metered_tiers":
      return {
        ...base,
        meter_id: price.meterId,
        tiers: tiersBody(price.tiers),
        ...(price.capAmount !== undefined ? { cap_amount: price.capAmount } : {}),
      };
  }
};

/** Amounts arrive as strings (`"0.50"`) or numbers; compare them as numbers. */
const normalizeAmounts = (value: unknown, key?: string): unknown => {
  if (Array.isArray(value)) return value.map((item) => normalizeAmounts(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeAmounts(v, k)]));
  }
  if (key === "unit_amount" && value !== null) return Number(value);
  return value;
};

/** The fields that define each price type, beyond currency and tax. */
const PRICE_KEYS: Record<ProductPrice["amountType"], readonly string[]> = {
  fixed: ["price_amount"],
  custom: ["minimum_amount", "maximum_amount", "preset_amount"],
  seat_based: ["tiers", "minimum_units"],
  unit_based: ["tiers", "minimum_units"],
  metered_unit: ["meter_id", "unit_amount", "cap_amount"],
  metered_tiers: ["meter_id", "tiers", "cap_amount"],
};

/** Fields Polar fills with a default when a create leaves them out. */
const SERVER_DEFAULTED = new Set(["minimum_amount", "minimum_units", "tax_behavior"]);

/** Whether an observed price already is the desired one. */
const priceMatches = (observed: PolarProductPrice, desired: Record<string, unknown>) => {
  const type = desired.amount_type as ProductPrice["amountType"];
  if (observed.amount_type !== type) return false;
  const seen = normalizeAmounts(observed) as Record<string, unknown>;
  const want = normalizeAmounts(desired) as Record<string, unknown>;
  return ["price_currency", "tax_behavior", ...PRICE_KEYS[type]].every((key) =>
    !(key in want) && SERVER_DEFAULTED.has(key)
      ? true
      : jsonEqual(seen[key] ?? null, want[key] ?? null),
  );
};

const activePrices = (product: PolarProduct) =>
  (product.prices as PolarProductPrice[]).filter((price) => !price.is_archived);

/**
 * Pair each desired price with an observed one it equals (kept by id), or
 * mark it new. Observed prices left unpaired are archived by the update.
 */
const planPrices = (product: PolarProduct, desired: ProductPrice[]) => {
  const unpaired = [...activePrices(product)];
  const items: ProductsUpdateRequestPricesItem[] = [];
  let added = 0;
  for (const price of desired) {
    const body = priceBody(price);
    const index = unpaired.findIndex((observed) => priceMatches(observed, body));
    if (index >= 0) {
      items.push({ id: unpaired[index]!.id });
      unpaired.splice(index, 1);
    } else {
      items.push(body as unknown as ProductsUpdateRequestPricesItem);
      added++;
    }
  }
  return { items, changed: added > 0 || unpaired.length > 0 };
};

const benefitIds = (product: PolarProduct) => product.benefits.map((benefit) => benefit.id);

const toAttrs = (product: PolarProduct) => ({
  id: product.id,
  name: product.name,
  description: product.description ?? undefined,
  recurringInterval: (product.recurring_interval ?? undefined) as Interval | undefined,
  recurringIntervalCount: product.recurring_interval_count ?? undefined,
  isRecurring: product.is_recurring,
  prices: activePrices(product).map(toPriceAttrs),
  benefits: benefitIds(product),
  visibility: product.visibility as "public" | "private" | "draft",
  externalId: product.external_id ?? undefined,
  metadata: userMetadata(product.metadata),
  organizationId: product.organization_id,
  createdAt: product.created_at,
});

const getById = (id: string) =>
  productsGet({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** The live product by id, else this stack's product by ownership metadata, archived or not. */
const observe = Effect.fn(function* (
  logicalId: string,
  instanceId: string,
  id: string | undefined,
) {
  if (id !== undefined) {
    const byId = yield* getById(id);
    if (byId !== undefined) return byId;
  }
  return yield* findOwned(
    Stream.concat(
      productsList.items({ limit: 100, is_archived: false }),
      productsList.items({ limit: 100, is_archived: true }),
    ),
    logicalId,
    instanceId,
    (product) => product.is_archived,
  );
});

const customFieldsBody = (fields: AttachedCustomField[] | undefined) =>
  (fields ?? []).map((field) => ({
    custom_field_id: field.customFieldId,
    required: field.required,
  }));

export const ProductProvider = () =>
  Provider.succeed(Product, {
    stables: ["id", "organizationId", "createdAt", "isRecurring"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (
        news.recurringInterval !== olds.recurringInterval ||
        (news.recurringIntervalCount ?? 1) !== (olds.recurringIntervalCount ?? 1)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      if ("id" in props) {
        const product = yield* getById(props.id);
        return product === undefined ? undefined : toAttrs(product);
      }
      // With Polar's Pricing as Code, every catalog version keeps the external
      // id, so several products can match; the current version is the one
      // checkouts sell. Products made through the API have one version.
      const matches = yield* collectAll(
        productsList.items({ limit: 100, external_id: props.externalId }),
      );
      const product = matches.find((p) => p.is_current) ?? matches[0];
      return product === undefined ? undefined : toAttrs(product);
    }),

    read: Effect.fn(function* ({ id, instanceId, output }) {
      const product = yield* observe(id, instanceId, output?.id);
      // An archived product is a destroyed one.
      if (product === undefined || product.is_archived) return undefined;
      const attrs = toAttrs(product);
      return (yield* hasAlchemyMetadata(id, product.metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const products = yield* collectAll(productsList.items({ limit: 100, is_archived: false }));
      return products.filter((product) => isAlchemyOwned(product.metadata)).map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
      const name =
        news.name ??
        output?.name ??
        (yield* createPhysicalName({ id, maxLength: NAME_MAX_LENGTH }));
      const metadata = yield* desiredMetadata(id, instanceId, news.metadata);
      const visibility = news.visibility ?? "public";
      const customFields = customFieldsBody(news.attachedCustomFields);

      let product = yield* observe(id, instanceId, output?.id);
      if (product === undefined) {
        const recurring =
          news.recurringInterval !== undefined
            ? {
                recurring_interval: news.recurringInterval,
                recurring_interval_count: news.recurringIntervalCount ?? 1,
                ...(news.trialInterval !== undefined ? { trial_interval: news.trialInterval } : {}),
                ...(news.trialIntervalCount !== undefined
                  ? { trial_interval_count: news.trialIntervalCount }
                  : {}),
                ...(news.trialPaymentSetupRequired !== undefined
                  ? { trial_payment_setup_required: news.trialPaymentSetupRequired }
                  : {}),
              }
            : { recurring_interval: null, recurring_interval_count: null };
        product = yield* productsCreate({
          body: {
            name,
            ...(news.description !== undefined ? { description: news.description } : {}),
            visibility,
            prices: news.prices.map(priceBody),
            ...(news.medias !== undefined ? { medias: news.medias } : {}),
            attached_custom_fields: customFields,
            ...(news.externalId !== undefined ? { external_id: news.externalId } : {}),
            metadata,
            ...recurring,
          } as unknown as ProductCreate,
        });
      }

      const prices = planPrices(product, news.prices);
      const observedFields = product.attached_custom_fields.map((field) => ({
        custom_field_id: field.custom_field_id,
        required: field.required,
      }));
      const update = {
        ...(product.is_archived ? { is_archived: false } : {}),
        ...(product.name !== name ? { name } : {}),
        ...((product.description ?? undefined) !== news.description
          ? { description: news.description ?? null }
          : {}),
        ...(product.visibility !== visibility ? { visibility } : {}),
        ...(prices.changed ? { prices: prices.items } : {}),
        ...(news.medias !== undefined &&
        !jsonEqual(
          product.medias.map((media) => media.id),
          news.medias,
        )
          ? { medias: news.medias }
          : {}),
        ...(!jsonEqual(observedFields, customFields)
          ? { attached_custom_fields: customFields }
          : {}),
        ...(news.recurringInterval !== undefined &&
        (product.trial_interval ?? undefined) !== news.trialInterval
          ? { trial_interval: news.trialInterval ?? null }
          : {}),
        ...(news.recurringInterval !== undefined &&
        (product.trial_interval_count ?? undefined) !== news.trialIntervalCount
          ? { trial_interval_count: news.trialIntervalCount ?? null }
          : {}),
        ...(news.trialPaymentSetupRequired !== undefined &&
        product.trial_payment_setup_required !== news.trialPaymentSetupRequired
          ? { trial_payment_setup_required: news.trialPaymentSetupRequired }
          : {}),
        ...(news.externalId !== undefined && (product.external_id ?? undefined) !== news.externalId
          ? { external_id: news.externalId }
          : {}),
        ...(metadataChanged(product.metadata, metadata) ? { metadata } : {}),
      };
      if (Object.keys(update).length > 0) {
        product = yield* productsUpdate({ id: product.id, ...update });
      }

      const desiredBenefits = news.benefits ?? [];
      if (!jsonEqual([...benefitIds(product)].sort(), [...desiredBenefits].sort())) {
        product = yield* productsUpdateBenefits({ id: product.id, benefits: desiredBenefits });
      }
      return toAttrs(product);
    }),

    delete: Effect.fn(function* ({ output }) {
      const product = yield* getById(output.id);
      if (product === undefined || product.is_archived) return;
      // Only products without orders, subscriptions, trials or discounts can
      // be deleted; the rest are archived.
      yield* productsDelete({ id: output.id }).pipe(
        Effect.catchTag("ProductNotDeletable", () =>
          productsUpdate({ id: output.id, is_archived: true }).pipe(Effect.asVoid),
        ),
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
