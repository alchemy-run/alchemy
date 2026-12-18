import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Polar from "@alchemy.run/polar";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { BINDING_CALLS, MISSING } from "./fixtures/binding-inputs.ts";
import PolarBindingsWorker, { type BindingName } from "./fixtures/bindings-worker.ts";
import { polarSandbox } from "./limit.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), Polar.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const tags = ["provider:polar", "provider:polar:bindings", "provider:cloudflare", "live"];

const Stack = Alchemy.Stack(
  "PolarBindingsStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const meter = yield* Polar.Meter("BindingMeter", {
      filter: {
        conjunction: "and",
        clauses: [{ property: "name", operator: "eq", value: "binding_call" }],
      },
      aggregation: { func: "count" },
    });
    const benefit = yield* Polar.Benefit("BindingFlag", {
      type: "feature_flag",
      description: "Alchemy binding flag",
    });
    const product = yield* Polar.Product("BindingProduct", {
      recurringInterval: "month",
      prices: [
        { amountType: "fixed", priceAmount: 1000 },
        { amountType: "metered_unit", meterId: meter.id, unitAmount: "1" },
      ],
      benefits: [benefit.id],
    });
    // Polar creates subscriptions by API only for free products.
    const free = yield* Polar.Product("BindingFreeProduct", {
      recurringInterval: "month",
      prices: [{ amountType: "fixed", priceAmount: 0 }],
    });
    const worker = yield* PolarBindingsWorker;
    return {
      freeProductId: free.id,
      url: worker.url.as<string>(),
      meterId: meter.id,
      benefitId: benefit.id,
      productId: product.id,
      organizationId: product.organizationId,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { exclusive: polarSandbox, timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: polarSandbox,
  timeout: 300_000,
});

type Outcome = { ok?: any; error?: string; message?: string };

/** Call a binding inside the deployed Worker, which uses the host's bound token. */
const call = (name: BindingName, input: unknown) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    // About 40 calls a minute, well under the sandbox's 100 a minute (see
    // limit.ts), leaving room for the deploy's own requests.
    yield* Effect.sleep("1500 millis");
    return yield* HttpClient.execute(
      HttpClientRequest.post(`${url.replace(/\/+$/, "")}/call/${name}`).pipe(
        HttpClientRequest.bodyJsonUnsafe(input),
      ),
    ).pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? response.json : Effect.fail(new Error(`HTTP ${response.status}`)),
      ),
      // A fresh workers.dev URL takes a few seconds to serve.
      Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
      Effect.map((body) => body as Outcome),
    );
  });

/** Like {@link call}, failing the test with Polar's error when the binding fails. */
const ok = (name: BindingName, input: unknown) =>
  Effect.flatMap(call(name, input), (outcome) =>
    outcome.error === undefined
      ? Effect.succeed(outcome.ok)
      : Effect.die(new Error(`${name}: ${outcome.error} ${outcome.message}`)),
  );

/**
 * The outcome of calling each binding with only its path parameters (a
 * well-formed id nothing has): list operations succeed, everything that
 * addresses one object is not found. Either way the request reached Polar
 * with the host's credentials.
 */
const EXPECTED: Partial<Record<BindingName, { ok: true } | { error: string }>> = {
  AcceptDispute: { error: "NotFound" },
  DeleteCustomerByExternalId: { error: "NotFound" },
  DeleteCustomerMember: { error: "NotFound" },
  DeleteCustomerMemberByExternalId: { error: "NotFound" },
  DeleteFile: { error: "NotFound" },
  ExportOrders: { ok: true },
  FinalizeOrder: { error: "NotFound" },
  GenerateOrderInvoice: { error: "NotFound" },
  GetBenefit: { error: "NotFound" },
  GetCheckoutLink: { error: "NotFound" },
  GetCustomField: { error: "NotFound" },
  GetCustomerMember: { error: "NotFound" },
  GetCustomerMemberByExternalId: { error: "NotFound" },
  GetCustomerMeter: { error: "NotFound" },
  GetDiscount: { error: "NotFound" },
  GetDispute: { error: "NotFound" },
  GetEvent: { error: "NotFound" },
  GetLicenseKey: { error: "NotFound" },
  GetLicenseKeyActivation: { error: "NotFound" },
  GetMeter: { error: "NotFound" },
  GetMeterByExternalId: { error: "NotFound" },
  GetOrder: { error: "NotFound" },
  GetOrderInvoice: { error: "NotFound" },
  GetOrderReceipt: { error: "NotFound" },
  GetOrganization: { error: "NotFound" },
  GetPayment: { error: "NotFound" },
  GetProduct: { error: "NotFound" },
  GetSubscription: { error: "NotFound" },
  ListBenefitFiles: { error: "NotFound" },
  ListBenefitGrants: { ok: true },
  ListBenefits: { ok: true },
  ListCheckoutLinks: { ok: true },
  ListCheckouts: { ok: true },
  ListCustomFields: { ok: true },
  ListCustomerMembersByExternalId: { error: "NotFound" },
  ListCustomerMeters: { ok: true },
  ListCustomerPaymentMethods: { error: "NotFound" },
  ListCustomerPaymentMethodsByExternalId: { error: "NotFound" },
  ListCustomers: { ok: true },
  ListDiscounts: { ok: true },
  ListDisputes: { ok: true },
  ListEventNames: { ok: true },
  ListEventTypes: { ok: true },
  ListEvents: { ok: true },
  ListFiles: { ok: true },
  ListGrantsOfBenefit: { error: "NotFound" },
  ListLicenseKeys: { ok: true },
  ListMeters: { ok: true },
  ListOrders: { ok: true },
  ListPayments: { ok: true },
  ListProducts: { ok: true },
  ListRefunds: { ok: true },
  ListSubscriptions: { ok: true },
  ListWebhookDeliveries: { ok: true },
  RedeliverWebhookEvent: { error: "NotFound" },
  ResendSeatInvitation: { error: "NotFound" },
  ReverseCustomerMeterCredit: { error: "NotFound" },
  RevokeBenefitGrant: { error: "NotFound" },
  RevokeSeat: { error: "NotFound" },
  RevokeSubscription: { error: "NotFound" },
  RotateLicenseKey: { error: "NotFound" },
  UpdateBenefitGrant: { error: "NotFound" },
  UpdateCustomerMember: { error: "NotFound" },
  UpdateCustomerMemberByExternalId: { error: "NotFound" },
  UpdateFile: { error: "NotFound" },
  UpdateLicenseKey: { error: "NotFound" },
  UpdateOrder: { error: "NotFound" },
  UpdateSubscription: { error: "NotFound" },
};

/**
 * Bindings that need a body: inputs that pass Polar's validation but point
 * at objects that don't exist.
 */
const MISSING_REFERENCES: Partial<Record<BindingName, (organizationId: string) => unknown>> = {
  ActivateLicenseKey: (organization_id) => ({
    key: "ALCHEMY-MISSING-KEY",
    organization_id,
    label: "alchemy-test",
  }),
  DeactivateLicenseKey: (organization_id) => ({
    key: "ALCHEMY-MISSING-KEY",
    organization_id,
    activation_id: MISSING,
  }),
  ValidateLicenseKey: (organization_id) => ({ key: "ALCHEMY-MISSING-KEY", organization_id }),
  AssignSeat: () => ({ subscription_id: MISSING, email: "polar-test+seat@alchemy.run" }),
  ListSeats: () => ({ subscription_id: MISSING }),
  CreateCustomerMemberByExternalId: () => ({
    external_id: "alchemy-missing",
    email: "polar-test+member@alchemy.run",
  }),
  CompleteFileUpload: () => ({
    id: MISSING,
    file_id: MISSING,
    path: "alchemy/missing.txt",
    parts: [{ number: 1, checksum_etag: "etag", checksum_sha256_base64: null }],
  }),
  UpdateEventType: () => ({ id: MISSING, label: "Alchemy" }),
};

describe("bindings without data", { tags, sequential: true }, () => {
  for (const [name, expected] of Object.entries(EXPECTED) as Array<
    [BindingName, { ok: true } | { error: string }]
  >) {
    test(
      name,
      Effect.gen(function* () {
        const outcome = yield* call(name, BINDING_CALLS[name].input);
        if ("ok" in expected) {
          expect(outcome.error).toBeUndefined();
        } else {
          expect(outcome.error).toEqual(expected.error);
        }
      }),
      { timeout: 120_000, exclusive: polarSandbox },
    );
  }

  for (const [name, input] of Object.entries(MISSING_REFERENCES) as Array<
    [BindingName, (organizationId: string) => unknown]
  >) {
    test(
      name,
      Effect.gen(function* () {
        const { organizationId } = yield* stack;
        const outcome = yield* call(name, input(organizationId));
        expect({ error: outcome.error, message: outcome.message }).toMatchObject({
          error: "NotFound",
        });
      }),
      { timeout: 120_000, exclusive: polarSandbox },
    );
  }
});

describe("bindings with typed refusals", { tags, sequential: true }, () => {
  test(
    "CreateOrder is refused until Polar enables off-session charges",
    Effect.gen(function* () {
      const outcome = yield* call("CreateOrder", {
        body: { customer_id: MISSING, product_id: MISSING },
      });
      expect(outcome.error).toEqual("OffSessionChargesNotEnabled");
    }),
    { timeout: 120_000, exclusive: polarSandbox },
  );

  test(
    "CreateRefund for a missing order is OrderNotFound",
    Effect.gen(function* () {
      const outcome = yield* call("CreateRefund", {
        order_id: MISSING,
        reason: "customer_request",
        amount: 100,
      });
      expect(outcome.error).toEqual("OrderNotFound");
    }),
    { timeout: 120_000, exclusive: polarSandbox },
  );
});

describe("customer, checkout and usage flow", { tags, sequential: true }, () => {
  test(
    "a customer buys, uses, and leaves",
    Effect.gen(function* () {
      const out = yield* stack;
      const label = out.url
        .replace(/[^a-z0-9]/gi, "")
        .slice(-24)
        .toLowerCase();
      const externalId = `alchemy-${label}`;

      // A leftover customer from an interrupted run.
      yield* call("DeleteCustomerByExternalId", { external_id: externalId });

      // A team customer, so it can have members besides its owner.
      const customer = yield* ok("CreateCustomer", {
        body: {
          type: "team",
          email: `polar-test+${label}@alchemy.run`,
          name: "Alchemy Test",
          external_id: externalId,
        },
      });
      expect(customer.external_id).toEqual(externalId);

      expect((yield* ok("GetCustomer", { id: customer.id })).id).toEqual(customer.id);
      expect((yield* ok("GetCustomerByExternalId", { external_id: externalId })).id).toEqual(
        customer.id,
      );
      expect(
        (yield* ok("UpdateCustomer", { id: customer.id, name: "Alchemy Renamed" })).name,
      ).toEqual("Alchemy Renamed");
      expect(
        (yield* ok("UpdateCustomerByExternalId", {
          external_id: externalId,
          metadata: { plan: "pro" },
        })).metadata.plan,
      ).toEqual("pro");

      const checkout = yield* ok("CreateCheckout", {
        body: {
          products: [out.productId],
          external_customer_id: externalId,
          success_url: "https://example.com/welcome?checkout_id={CHECKOUT_ID}",
        },
      });
      expect(checkout.url).toMatch(/^https:\/\//);
      expect((yield* ok("GetCheckout", { id: checkout.id })).id).toEqual(checkout.id);
      const updatedCheckout = yield* ok("UpdateCheckout", {
        id: checkout.id,
        metadata: { source: "alchemy" },
      });
      expect(updatedCheckout.metadata.source).toEqual("alchemy");

      // A team customer's portal session is for one of its members: the owner.
      const owners = yield* ok("ListCustomerMembersByExternalId", { external_id: externalId });
      const session = yield* ok("CreateCustomerSession", {
        body: {
          external_customer_id: externalId,
          member_id: owners.items[0].id,
        },
      });
      expect(session.customer_portal_url).toMatch(/^https:\/\//);

      const grant = yield* ok("GrantBenefit", {
        body: {
          customer_id: customer.id,
          benefit_id: out.benefitId,
        },
      });
      expect(grant.benefit_id).toEqual(out.benefitId);
      const state = yield* ok("GetCustomerStateByExternalId", { external_id: externalId });
      expect(state.id).toEqual(customer.id);
      expect((yield* ok("GetCustomerState", { id: customer.id })).id).toEqual(customer.id);

      const ingested = yield* ok("IngestEvents", {
        events: [{ name: "binding_call", external_customer_id: externalId }],
      });
      expect(ingested.inserted).toEqual(1);

      const now = new Date();
      const yesterday = new Date(now.getTime() - 86_400_000);
      const quantities = yield* ok("GetMeterQuantities", {
        id: out.meterId,
        start_timestamp: yesterday.toISOString(),
        end_timestamp: now.toISOString(),
        interval: "day",
      });
      expect(Array.isArray(quantities.quantities)).toEqual(true);

      const metrics = yield* ok("GetMetrics", {
        start_date: yesterday.toISOString().slice(0, 10),
        end_date: now.toISOString().slice(0, 10),
        interval: "day",
      });
      expect(Array.isArray(metrics.periods)).toEqual(true);

      const credited = yield* call("CreditCustomerMeter", {
        body: {
          customer_id: customer.id,
          meter_id: out.meterId,
          units: 10,
        },
      });
      expect(credited.error).toBeUndefined();

      const member = yield* ok("CreateCustomerMember", {
        id: customer.id,
        email: `polar-test+member-${label}@alchemy.run`,
      });
      const members = yield* ok("ListCustomerMembers", { id: customer.id });
      expect(members.items.map((m: { id: string }) => m.id)).toContain(member.id);
      yield* ok("DeleteCustomerMember", { id: customer.id, member_id: member.id });

      const subscription = yield* ok("CreateSubscription", {
        body: {
          product_id: out.freeProductId,
          external_customer_id: externalId,
        },
      });
      expect(subscription.product_id).toEqual(out.freeProductId);
      const subscriptions = yield* ok("ListSubscriptions", { external_customer_id: externalId });
      expect(subscriptions.items.map((s: { id: string }) => s.id)).toContain(subscription.id);
      yield* ok("RevokeSubscription", { id: subscription.id });

      const file = yield* ok("CreateFile", {
        body: {
          service: "downloadable",
          name: "alchemy.txt",
          mime_type: "text/plain",
          size: 7,
          upload: { parts: [{ number: 1, chunk_start: 0, chunk_end: 7 }] },
        },
      });
      expect(file.upload.parts).toHaveLength(1);
      yield* ok("DeleteFile", { id: file.id });

      yield* ok("DeleteCustomer", { id: customer.id });
      expect((yield* call("GetCustomer", { id: customer.id })).error).toEqual("NotFound");
    }),
    { timeout: 180_000, exclusive: polarSandbox },
  );
});
