import {
  checkoutLinksCreate,
  checkoutLinksDelete,
  checkoutLinksGet,
  checkoutLinksList,
  checkoutLinksUpdate,
  type CheckoutLink as PolarCheckoutLink,
} from "@distilled.cloud/polar";
import { Unowned } from "alchemy/AdoptPolicy";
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
import type { Interval } from "./Product.ts";
import type { Providers } from "./Providers.ts";

export interface CheckoutLinkProps {
  /** Ids of the {@link Product}s the buyer can choose between (at least one). */
  products: string[];
  /** Internal label, shown only in your dashboard. */
  label?: string;
  /**
   * Where the buyer lands after paying. `{CHECKOUT_ID}` in the URL is
   * replaced with the checkout id.
   */
  successUrl?: string;
  /** Where the checkout's back button goes. */
  returnUrl?: string;
  /**
   * Whether the buyer can enter a discount code.
   * @default true
   */
  allowDiscountCodes?: boolean;
  /**
   * Whether the buyer must give a full billing address.
   * @default false
   */
  requireBillingAddress?: boolean;
  /** Id of a {@link Discount} applied automatically. */
  discountId?: string;
  /** Number of seats preselected for a seat-based product. */
  seats?: number;
  /** Number of units preselected for a unit-based product. */
  units?: number;
  /** Trial length unit, overriding the product's trial. */
  trialInterval?: Interval;
  /** Number of trial intervals, overriding the product's trial. */
  trialIntervalCount?: number;
  /**
   * User-defined metadata, copied onto checkouts made from the link.
   * Alchemy ownership keys are merged in automatically.
   */
  metadata?: Record<string, string>;
}

export type CheckoutLink = Resource<
  "Polar.CheckoutLink",
  CheckoutLinkProps,
  {
    /** Polar checkout link id. */
    id: string;
    /** The shareable URL that starts a checkout. */
    url: string;
    /** Ids of the products offered. */
    products: string[];
    /** Internal label, if set. */
    label: string | undefined;
    /** Success URL, if set. */
    successUrl: string | undefined;
    /** Return URL, if set. */
    returnUrl: string | undefined;
    /** Whether discount codes are allowed. */
    allowDiscountCodes: boolean;
    /** Whether a full billing address is required. */
    requireBillingAddress: boolean;
    /** The discount applied automatically, if set. */
    discountId: string | undefined;
    /** User-defined metadata (Alchemy ownership keys stripped). */
    metadata: Record<string, string>;
    /** Organization the link belongs to. */
    organizationId: string;
  },
  never,
  Providers,
  CheckoutLinkLookup
>;

/** Props for {@link CheckoutLink.lookup}: find a link this stack doesn't manage. */
export interface CheckoutLinkLookup {
  /** Polar checkout link id. */
  id: string;
}

/**
 * A Polar Checkout Link — a stable URL that opens a hosted checkout for one
 * or more {@link Product}s. Share it, put it behind a "Buy" button, or embed
 * it. For a checkout per visitor with prefilled customer data, create a
 * checkout session at runtime with the `CreateCheckout` binding instead.
 *
 * Every field updates in place and the URL stays the same.
 *
 * @see https://polar.sh/docs/features/checkout/links
 *
 * ### Selling a product
 * **Example:** A link for the Pro plan
 * ```typescript
 * const pro = yield* Polar.Product("Pro", {
 *   recurringInterval: "month",
 *   prices: [{ amountType: "fixed", priceAmount: 2000 }],
 * });
 * const buy = yield* Polar.CheckoutLink("BuyPro", {
 *   products: [pro.id],
 *   successUrl: "https://example.com/welcome?checkout_id={CHECKOUT_ID}",
 * });
 * // buy.url → https://buy.polar.sh/polar_cl_…
 * ```
 *
 * ### Plan choice with a discount
 * **Example:** Monthly or yearly, launch discount applied
 * ```typescript
 * const link = yield* Polar.CheckoutLink("Upgrade", {
 *   products: [monthly.id, yearly.id],
 *   discountId: launch.id,
 *   allowDiscountCodes: false,
 *   label: "Launch email",
 * });
 * ```
 *
 * @resource
 * @product Checkout
 */
export const CheckoutLink = Resource<CheckoutLink>("Polar.CheckoutLink");

const toAttrs = (link: PolarCheckoutLink) => ({
  id: link.id,
  url: link.url,
  products: link.products.map((product) => product.id),
  label: link.label ?? undefined,
  successUrl: link.success_url ?? undefined,
  returnUrl: link.return_url ?? undefined,
  allowDiscountCodes: link.allow_discount_codes,
  requireBillingAddress: link.require_billing_address,
  discountId: link.discount_id ?? undefined,
  metadata: userMetadata(link.metadata),
  organizationId: link.organization_id,
});

const getById = (id: string) =>
  checkoutLinksGet({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const observe = Effect.fn(function* (
  logicalId: string,
  instanceId: string,
  id: string | undefined,
) {
  if (id !== undefined) {
    const byId = yield* getById(id);
    if (byId !== undefined) return byId;
  }
  return yield* findOwned(checkoutLinksList.items({ limit: 100 }), logicalId, instanceId);
});

/** The settings Polar takes on both create and update, from the props. */
const bodyOf = (news: CheckoutLinkProps) => ({
  products: news.products,
  label: news.label ?? null,
  success_url: news.successUrl ?? null,
  return_url: news.returnUrl ?? null,
  allow_discount_codes: news.allowDiscountCodes ?? true,
  require_billing_address: news.requireBillingAddress ?? false,
  discount_id: news.discountId ?? null,
  seats: news.seats ?? null,
  units: news.units ?? null,
  trial_interval: news.trialInterval ?? null,
  trial_interval_count: news.trialIntervalCount ?? null,
});

export const CheckoutLinkProvider = () =>
  Provider.succeed(CheckoutLink, {
    stables: ["id", "url", "organizationId"],

    lookup: Effect.fn(function* ({ id }) {
      const link = yield* getById(id);
      return link === undefined ? undefined : toAttrs(link);
    }),

    read: Effect.fn(function* ({ id, instanceId, output }) {
      const link = yield* observe(id, instanceId, output?.id);
      if (link === undefined) return undefined;
      const attrs = toAttrs(link);
      return (yield* hasAlchemyMetadata(id, link.metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const links = yield* collectAll(checkoutLinksList.items({ limit: 100 }));
      return links.filter((link) => isAlchemyOwned(link.metadata)).map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
      const metadata = yield* desiredMetadata(id, instanceId, news.metadata);
      const body = bodyOf(news);

      const link = yield* observe(id, instanceId, output?.id);
      if (link === undefined) {
        return toAttrs(
          yield* checkoutLinksCreate({ payment_processor: "stripe", ...body, metadata }),
        );
      }

      const observed = {
        products: link.products.map((product) => product.id).sort(),
        label: link.label ?? null,
        success_url: link.success_url ?? null,
        return_url: link.return_url ?? null,
        allow_discount_codes: link.allow_discount_codes,
        require_billing_address: link.require_billing_address,
        discount_id: link.discount_id ?? null,
        seats: link.seats ?? null,
        units: link.units ?? null,
        trial_interval: link.trial_interval ?? null,
        trial_interval_count: link.trial_interval_count ?? null,
      };
      if (
        jsonEqual(observed, { ...body, products: [...body.products].sort() }) &&
        !metadataChanged(link.metadata, metadata)
      ) {
        return toAttrs(link);
      }
      return toAttrs(yield* checkoutLinksUpdate({ id: link.id, ...body, metadata }));
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* checkoutLinksDelete({ id: output.id }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
