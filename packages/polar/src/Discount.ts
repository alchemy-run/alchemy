import {
  discountsCreate,
  discountsDelete,
  discountsGet,
  discountsList,
  discountsUpdate,
  type Discount as PolarDiscount,
  type DiscountCreate,
} from "@distilled.cloud/polar";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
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

interface DiscountBaseProps {
  /**
   * Name shown to the customer at checkout. If omitted, a unique name is
   * generated from the stack, stage, and logical id.
   */
  name?: string;
  /**
   * Code customers type at checkout, case-insensitive and unique in the
   * organization. Without one, the discount only applies through a checkout
   * link or a checkout session that names it.
   */
  code?: string;
  /**
   * How long a subscription keeps the discount: the first payment, every
   * payment, or {@link durationInMonths} months.
   */
  duration: "once" | "forever" | "repeating";
  /** Number of months a `repeating` discount lasts. */
  durationInMonths?: number;
  /** ISO timestamp the code becomes redeemable. */
  startsAt?: string;
  /** ISO timestamp the code stops being redeemable. */
  endsAt?: string;
  /** Total number of redemptions allowed. */
  maxRedemptions?: number;
  /** Number of redemptions allowed per customer. */
  maxRedemptionsPerCustomer?: number;
  /** Ids of the {@link Product}s it applies to; every product if omitted. */
  products?: string[];
  /**
   * User-defined metadata. Alchemy ownership keys are merged in
   * automatically.
   */
  metadata?: Record<string, string>;
}

export type DiscountProps =
  | (DiscountBaseProps & {
      type: "percentage";
      /** The discount in basis points: `2500` is 25%. */
      basisPoints: number;
    })
  | (DiscountBaseProps & {
      type: "fixed";
      /** The amount off per currency, in cents: `{ usd: 500 }`. */
      amounts: Record<string, number>;
    });

export type Discount = Resource<
  "Polar.Discount",
  DiscountProps,
  {
    /** Polar discount id. */
    id: string;
    /** Name shown at checkout. */
    name: string;
    /** The checkout code, if set. */
    code: string | undefined;
    /** Percentage or fixed amount. */
    type: "percentage" | "fixed";
    /** The discount in basis points, for a percentage discount. */
    basisPoints: number | undefined;
    /** The amount off per currency, for a fixed discount. */
    amounts: Record<string, number> | undefined;
    /** How long a subscription keeps the discount. */
    duration: "once" | "forever" | "repeating";
    /** Months a `repeating` discount lasts. */
    durationInMonths: number | undefined;
    /** Times the discount has been redeemed. */
    redemptionsCount: number;
    /** Ids of the products it applies to (empty: every product). */
    products: string[];
    /** User-defined metadata (Alchemy ownership keys stripped). */
    metadata: Record<string, string>;
    /** Organization the discount belongs to. */
    organizationId: string;
    /** ISO timestamp when the discount was created. */
    createdAt: string;
  },
  never,
  Providers,
  DiscountLookup
>;

/** Props for {@link Discount.lookup}: find a discount this stack doesn't manage. */
export interface DiscountLookup {
  /** Polar discount id. */
  id: string;
}

/**
 * A Polar Discount — a percentage or fixed amount off, redeemed with a code
 * at checkout or applied by a checkout link.
 *
 * Polar can't change a discount's type or duration, so changing `type`,
 * `duration`, or `durationInMonths` replaces it; everything else updates in
 * place.
 * Destroying a discount deletes it; orders already placed keep their
 * discount.
 *
 * @see https://polar.sh/docs/features/discounts
 *
 * ### Percentage off
 * **Example:** 25% off the first three months with a code
 * ```typescript
 * const launch = yield* Polar.Discount("Launch", {
 *   name: "Launch week",
 *   code: "LAUNCH25",
 *   type: "percentage",
 *   basisPoints: 2500,
 *   duration: "repeating",
 *   durationInMonths: 3,
 * });
 * ```
 *
 * ### Fixed amount off
 * **Example:** $5 off one product, limited to 100 redemptions
 * ```typescript
 * const fiveOff = yield* Polar.Discount("FiveOff", {
 *   type: "fixed",
 *   amounts: { usd: 500 },
 *   duration: "once",
 *   products: [pro.id],
 *   maxRedemptions: 100,
 * });
 * ```
 *
 * @resource
 * @product Discount
 */
export const Discount = Resource<Discount>("Polar.Discount");

const NAME_MAX_LENGTH = 64;

const toAttrs = (discount: PolarDiscount) => ({
  id: discount.id,
  name: discount.name,
  code: discount.code ?? undefined,
  type: discount.type as "percentage" | "fixed",
  basisPoints: "basis_points" in discount ? discount.basis_points : undefined,
  amounts: "amounts" in discount ? (discount.amounts as Record<string, number>) : undefined,
  duration: discount.duration as "once" | "forever" | "repeating",
  durationInMonths:
    "duration_in_months" in discount ? (discount.duration_in_months as number) : undefined,
  redemptionsCount: discount.redemptions_count,
  products: discount.products.map((product) => product.id),
  metadata: userMetadata(discount.metadata),
  organizationId: discount.organization_id,
  createdAt: discount.created_at,
});

const getById = (id: string) =>
  discountsGet({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const observe = Effect.fn(function* (
  logicalId: string,
  instanceId: string,
  id: string | undefined,
) {
  if (id !== undefined) {
    const byId = yield* getById(id);
    if (byId !== undefined) return byId;
  }
  return yield* findOwned(discountsList.items({ limit: 100 }), logicalId, instanceId);
});

/** The fields Polar takes on both create and update, from the props. */
const bodyOf = (news: DiscountProps, name: string) => ({
  name,
  code: news.code ?? null,
  type: news.type,
  duration: news.duration,
  ...(news.duration === "repeating" ? { duration_in_months: news.durationInMonths ?? 1 } : {}),
  ...(news.type === "percentage" ? { basis_points: news.basisPoints } : { amounts: news.amounts }),
  starts_at: news.startsAt ?? null,
  ends_at: news.endsAt ?? null,
  max_redemptions: news.maxRedemptions ?? null,
  max_redemptions_per_customer: news.maxRedemptionsPerCustomer ?? null,
  products: news.products ?? [],
});

/** Polar returns timestamps with an offset; compare them as instants. */
const sameInstant = (a: string | null | undefined, b: string | null | undefined) =>
  a == null || b == null ? (a ?? null) === (b ?? null) : Date.parse(a) === Date.parse(b);

export const DiscountProvider = () =>
  Provider.succeed(Discount, {
    stables: ["id", "organizationId", "createdAt"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      // `body.type: Type cannot be changed.`, `body.duration: Duration cannot be changed.`
      if (
        news.type !== olds.type ||
        news.duration !== olds.duration ||
        (news.duration === "repeating" && news.durationInMonths !== olds.durationInMonths)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ id }) {
      const discount = yield* getById(id);
      return discount === undefined ? undefined : toAttrs(discount);
    }),

    read: Effect.fn(function* ({ id, instanceId, output }) {
      const discount = yield* observe(id, instanceId, output?.id);
      if (discount === undefined) return undefined;
      const attrs = toAttrs(discount);
      return (yield* hasAlchemyMetadata(id, discount.metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const discounts = yield* collectAll(discountsList.items({ limit: 100 }));
      return discounts.filter((discount) => isAlchemyOwned(discount.metadata)).map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
      const name =
        news.name ??
        output?.name ??
        (yield* createPhysicalName({ id, maxLength: NAME_MAX_LENGTH }));
      const metadata = yield* desiredMetadata(id, instanceId, news.metadata);
      const body = bodyOf(news, name);

      let discount = yield* observe(id, instanceId, output?.id);
      if (discount === undefined) {
        return toAttrs(
          yield* discountsCreate({ body: { ...body, metadata } as unknown as DiscountCreate }),
        );
      }

      const attrs = toAttrs(discount);
      const changed =
        attrs.name !== body.name ||
        (attrs.code ?? null) !== body.code ||
        attrs.type !== body.type ||
        attrs.duration !== body.duration ||
        (news.duration === "repeating" && attrs.durationInMonths !== body.duration_in_months) ||
        (news.type === "percentage"
          ? attrs.basisPoints !== news.basisPoints
          : !jsonEqual(attrs.amounts, news.amounts)) ||
        !sameInstant(discount.starts_at, body.starts_at) ||
        !sameInstant(discount.ends_at, body.ends_at) ||
        (discount.max_redemptions ?? null) !== body.max_redemptions ||
        (discount.max_redemptions_per_customer ?? null) !== body.max_redemptions_per_customer ||
        !jsonEqual([...attrs.products].sort(), [...body.products].sort()) ||
        metadataChanged(discount.metadata, metadata);
      if (!changed) return attrs;

      // Type and duration are fixed at creation (`diff` replaces on a change).
      const {
        type: _type,
        duration: _duration,
        duration_in_months: _months,
        ...mutable
      } = body as typeof body & { duration_in_months?: number };
      discount = yield* discountsUpdate({ id: discount.id, ...mutable, metadata });
      return toAttrs(discount);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* discountsDelete({ id: output.id }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
