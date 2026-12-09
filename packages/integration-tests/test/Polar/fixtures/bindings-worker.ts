import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Polar from "@alchemy.run/polar";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/** Every Polar binding the fixture serves at `POST /call/<Name>`. */
export const BINDING_NAMES = [
  "IngestEvents",
  "ListEvents",
  "GetEvent",
  "ListEventNames",
  "ListEventTypes",
  "UpdateEventType",
  "GetMeter",
  "GetMeterByExternalId",
  "ListMeters",
  "GetMeterQuantities",
  "GetCustomerMeter",
  "ListCustomerMeters",
  "CreditCustomerMeter",
  "ReverseCustomerMeterCredit",
  "GetMetrics",
  "CreateCheckout",
  "GetCheckout",
  "UpdateCheckout",
  "ListCheckouts",
  "GetCheckoutLink",
  "ListCheckoutLinks",
  "GetCustomField",
  "ListCustomFields",
  "GetDiscount",
  "ListDiscounts",
  "GetProduct",
  "ListProducts",
  "GetBenefit",
  "ListBenefits",
  "ListBenefitFiles",
  "ListGrantsOfBenefit",
  "GrantBenefit",
  "ListBenefitGrants",
  "UpdateBenefitGrant",
  "RevokeBenefitGrant",
  "GetOrganization",
  "CreateCustomer",
  "GetCustomer",
  "GetCustomerByExternalId",
  "UpdateCustomer",
  "UpdateCustomerByExternalId",
  "DeleteCustomer",
  "DeleteCustomerByExternalId",
  "ListCustomers",
  "GetCustomerState",
  "GetCustomerStateByExternalId",
  "ListCustomerPaymentMethods",
  "ListCustomerPaymentMethodsByExternalId",
  "CreateCustomerSession",
  "ListCustomerMembers",
  "ListCustomerMembersByExternalId",
  "CreateCustomerMember",
  "CreateCustomerMemberByExternalId",
  "GetCustomerMember",
  "GetCustomerMemberByExternalId",
  "UpdateCustomerMember",
  "UpdateCustomerMemberByExternalId",
  "DeleteCustomerMember",
  "DeleteCustomerMemberByExternalId",
  "AssignSeat",
  "ListSeats",
  "RevokeSeat",
  "ResendSeatInvitation",
  "CreateSubscription",
  "GetSubscription",
  "ListSubscriptions",
  "UpdateSubscription",
  "RevokeSubscription",
  "CreateOrder",
  "GetOrder",
  "ListOrders",
  "UpdateOrder",
  "ExportOrders",
  "FinalizeOrder",
  "GenerateOrderInvoice",
  "GetOrderInvoice",
  "GetOrderReceipt",
  "GetPayment",
  "ListPayments",
  "CreateRefund",
  "ListRefunds",
  "GetDispute",
  "ListDisputes",
  "AcceptDispute",
  "ValidateLicenseKey",
  "ActivateLicenseKey",
  "DeactivateLicenseKey",
  "GetLicenseKey",
  "ListLicenseKeys",
  "UpdateLicenseKey",
  "RotateLicenseKey",
  "GetLicenseKeyActivation",
  "CreateFile",
  "CompleteFileUpload",
  "UpdateFile",
  "DeleteFile",
  "ListFiles",
  "ListWebhookDeliveries",
  "RedeliverWebhookEvent",
] as const;

export type BindingName = (typeof BINDING_NAMES)[number];

type Client = (
  input: unknown,
) => Effect.Effect<
  unknown,
  { readonly _tag: string; readonly message?: string; readonly cause?: unknown }
>;

const bindings = Layer.mergeAll(
  Layer.mergeAll(
    Polar.IngestEventsHttp,
    Polar.ListEventsHttp,
    Polar.GetEventHttp,
    Polar.ListEventNamesHttp,
    Polar.ListEventTypesHttp,
    Polar.UpdateEventTypeHttp,
    Polar.GetMeterHttp,
    Polar.GetMeterByExternalIdHttp,
    Polar.ListMetersHttp,
    Polar.GetMeterQuantitiesHttp,
    Polar.GetCustomerMeterHttp,
    Polar.ListCustomerMetersHttp,
    Polar.CreditCustomerMeterHttp,
    Polar.ReverseCustomerMeterCreditHttp,
    Polar.GetMetricsHttp,
    Polar.CreateCheckoutHttp,
    Polar.GetCheckoutHttp,
    Polar.UpdateCheckoutHttp,
    Polar.ListCheckoutsHttp,
    Polar.GetCheckoutLinkHttp,
    Polar.ListCheckoutLinksHttp,
    Polar.GetCustomFieldHttp,
    Polar.ListCustomFieldsHttp,
    Polar.GetDiscountHttp,
    Polar.ListDiscountsHttp,
    Polar.GetProductHttp,
    Polar.ListProductsHttp,
    Polar.GetBenefitHttp,
    Polar.ListBenefitsHttp,
    Polar.ListBenefitFilesHttp,
    Polar.ListGrantsOfBenefitHttp,
    Polar.GrantBenefitHttp,
    Polar.ListBenefitGrantsHttp,
    Polar.UpdateBenefitGrantHttp,
    Polar.RevokeBenefitGrantHttp,
    Polar.GetOrganizationHttp,
    Polar.CreateCustomerHttp,
    Polar.GetCustomerHttp,
    Polar.GetCustomerByExternalIdHttp,
    Polar.UpdateCustomerHttp,
  ),
  Layer.mergeAll(
    Polar.UpdateCustomerByExternalIdHttp,
    Polar.DeleteCustomerHttp,
    Polar.DeleteCustomerByExternalIdHttp,
    Polar.ListCustomersHttp,
    Polar.GetCustomerStateHttp,
    Polar.GetCustomerStateByExternalIdHttp,
    Polar.ListCustomerPaymentMethodsHttp,
    Polar.ListCustomerPaymentMethodsByExternalIdHttp,
    Polar.CreateCustomerSessionHttp,
    Polar.ListCustomerMembersHttp,
    Polar.ListCustomerMembersByExternalIdHttp,
    Polar.CreateCustomerMemberHttp,
    Polar.CreateCustomerMemberByExternalIdHttp,
    Polar.GetCustomerMemberHttp,
    Polar.GetCustomerMemberByExternalIdHttp,
    Polar.UpdateCustomerMemberHttp,
    Polar.UpdateCustomerMemberByExternalIdHttp,
    Polar.DeleteCustomerMemberHttp,
    Polar.DeleteCustomerMemberByExternalIdHttp,
    Polar.AssignSeatHttp,
    Polar.ListSeatsHttp,
    Polar.RevokeSeatHttp,
    Polar.ResendSeatInvitationHttp,
    Polar.CreateSubscriptionHttp,
    Polar.GetSubscriptionHttp,
    Polar.ListSubscriptionsHttp,
    Polar.UpdateSubscriptionHttp,
    Polar.RevokeSubscriptionHttp,
    Polar.CreateOrderHttp,
    Polar.GetOrderHttp,
    Polar.ListOrdersHttp,
    Polar.UpdateOrderHttp,
    Polar.ExportOrdersHttp,
    Polar.FinalizeOrderHttp,
    Polar.GenerateOrderInvoiceHttp,
    Polar.GetOrderInvoiceHttp,
    Polar.GetOrderReceiptHttp,
    Polar.GetPaymentHttp,
    Polar.ListPaymentsHttp,
    Polar.CreateRefundHttp,
  ),
  Layer.mergeAll(
    Polar.ListRefundsHttp,
    Polar.GetDisputeHttp,
    Polar.ListDisputesHttp,
    Polar.AcceptDisputeHttp,
    Polar.ValidateLicenseKeyHttp,
    Polar.ActivateLicenseKeyHttp,
    Polar.DeactivateLicenseKeyHttp,
    Polar.GetLicenseKeyHttp,
    Polar.ListLicenseKeysHttp,
    Polar.UpdateLicenseKeyHttp,
    Polar.RotateLicenseKeyHttp,
    Polar.GetLicenseKeyActivationHttp,
    Polar.CreateFileHttp,
    Polar.CompleteFileUploadHttp,
    Polar.UpdateFileHttp,
    Polar.DeleteFileHttp,
    Polar.ListFilesHttp,
    Polar.ListWebhookDeliveriesHttp,
    Polar.RedeliverWebhookEventHttp,
  ),
);

/**
 * Calls one Polar binding per request with the JSON body as its input, and
 * answers `{ ok: result }` or `{ error: tag, message }`, so the test can
 * assert each binding's outcome from a deployed host.
 */
export default class PolarBindingsWorker extends Cloudflare.Worker<PolarBindingsWorker>()(
  "PolarBindingsWorker",
  {
    main: import.meta.url,
  },
  Effect.gen(function* () {
    const clients: Partial<Record<BindingName, Client>> = {};
    for (const name of BINDING_NAMES) {
      // Every binding has the same shape: `() => Effect<(input) => Effect<…>>`.
      const service = Polar[name] as unknown as () => Effect.Effect<Client>;
      clients[name] = yield* service();
    }

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const match = /^\/call\/([A-Za-z]+)/.exec(new URL(request.url, "http://x").pathname);
        if (match === null) return HttpServerResponse.text("ok");
        const client = clients[match[1] as BindingName];
        if (client === undefined) {
          return yield* HttpServerResponse.json({ error: "UnknownBinding" }, { status: 404 });
        }
        const input = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
        return yield* client(input).pipe(
          Effect.flatMap((ok) => HttpServerResponse.json({ ok })),
          Effect.catch((error) =>
            HttpServerResponse.json({
              error: error._tag,
              message: error.message ?? "",
              cause: error.cause === undefined ? undefined : String(error.cause),
            }),
          ),
          Effect.orDie,
        );
      }),
    };
  }).pipe(Effect.provide(bindings)),
) {}
