#!/usr/bin/env node
/**
 * Generates one `Binding.Service` (`src/<Name>.ts`) and its HTTP layer
 * (`src/<Name>Http.ts`) per row of {@link BINDINGS}: every data-plane
 * operation of `@distilled.cloud/polar` a runtime calls with an organization
 * access token. The summary and token scopes come from the Polar OpenAPI
 * spec; `example` overrides the generated JSDoc example.
 *
 * Run after adding a row or after a spec update:
 *
 *   node packages/polar/scripts/generate-bindings.ts && pnpm exec oxfmt packages/polar/src
 *
 * Operations deliberately left out (see the Polar docs overview):
 * customer-portal operations (authenticated by a customer session, called
 * from your customer's browser), checkout `client*` operations and seat
 * claims (public, browser-side), OAuth2 client operations and
 * `organizations:create` (need a personal access token).
 */
import * as fs from "node:fs";
import * as path from "node:path";

interface Row {
  /** Binding name, `<Verb><Noun>`. */
  name: string;
  /** The distilled operation. */
  op: string;
  /** API-reference product group. */
  product: string;
  /** Hand-written example body (the lines inside the code fence). */
  example?: string;
}

const BINDINGS: Row[] = [
  // Usage events
  {
    name: "IngestEvents",
    op: "eventsIngest",
    product: "Usage",
    example: `const ingest = yield* Polar.IngestEvents();

// in a request handler: one event per billable action
yield* ingest({
  events: [
    {
      name: "api_call",
      external_customer_id: userId,
      metadata: { route: "/v1/search", tokens: 512 },
    },
  ],
});`,
  },
  { name: "ListEvents", op: "eventsList", product: "Usage" },
  { name: "GetEvent", op: "eventsGet", product: "Usage" },
  { name: "ListEventNames", op: "eventsListNames", product: "Usage" },
  { name: "ListEventTypes", op: "eventTypesList", product: "Usage" },
  { name: "UpdateEventType", op: "eventTypesUpdate", product: "Usage" },
  { name: "GetMeter", op: "metersGet", product: "Usage" },
  { name: "GetMeterByExternalId", op: "metersGetExternal", product: "Usage" },
  { name: "ListMeters", op: "metersList", product: "Usage" },
  {
    name: "GetMeterQuantities",
    op: "metersQuantities",
    product: "Usage",
    example: `const quantities = yield* Polar.GetMeterQuantities();

const usage = yield* quantities({
  id: meter.id,
  start_timestamp: "2026-12-01T00:00:00Z",
  end_timestamp: "2026-12-31T23:59:59Z",
  interval: "day",
  external_customer_id: userId,
});
// usage.quantities: [{ timestamp, quantity }, …]`,
  },
  {
    name: "GetCustomerMeter",
    op: "customerMetersGet",
    product: "Usage",
  },
  {
    name: "ListCustomerMeters",
    op: "customerMetersList",
    product: "Usage",
    example: `const customerMeters = yield* Polar.ListCustomerMeters();

// how much of each meter a customer has used and has left
const page = yield* customerMeters({ external_customer_id: userId });
for (const meter of page.items) {
  // meter.consumed_units, meter.credited_units, meter.balance
}`,
  },
  { name: "CreditCustomerMeter", op: "customerMetersCredits", product: "Usage" },
  { name: "ReverseCustomerMeterCredit", op: "customerMetersReverseCredit", product: "Usage" },
  { name: "GetMetrics", op: "metricsGet", product: "Usage" },

  // Checkout
  {
    name: "CreateCheckout",
    op: "checkoutsCreate",
    product: "Checkout",
    example: `const createCheckout = yield* Polar.CreateCheckout();

// in a request handler: start a checkout for the signed-in user
const checkout = yield* createCheckout({
  body: {
    products: [productId],
    external_customer_id: userId,
    customer_email: email,
    success_url: "https://example.com/welcome?checkout_id={CHECKOUT_ID}",
  },
});
// redirect to checkout.url`,
  },
  { name: "GetCheckout", op: "checkoutsGet", product: "Checkout" },
  { name: "UpdateCheckout", op: "checkoutsUpdate", product: "Checkout" },
  { name: "ListCheckouts", op: "checkoutsList", product: "Checkout" },
  { name: "GetCheckoutLink", op: "checkoutLinksGet", product: "Checkout" },
  { name: "ListCheckoutLinks", op: "checkoutLinksList", product: "Checkout" },
  { name: "GetCustomField", op: "customFieldsGet", product: "Checkout" },
  { name: "ListCustomFields", op: "customFieldsList", product: "Checkout" },
  { name: "GetDiscount", op: "discountsGet", product: "Discount" },
  { name: "ListDiscounts", op: "discountsList", product: "Discount" },

  // Catalog reads
  { name: "GetProduct", op: "productsGet", product: "Product" },
  {
    name: "ListProducts",
    op: "productsList",
    product: "Product",
    example: `const listProducts = yield* Polar.ListProducts();

// render a pricing page from the live catalog
const page = yield* listProducts({ is_archived: false, visibility: ["public"] });
const plans = page.items.map((product) => ({ id: product.id, name: product.name }));`,
  },
  { name: "GetBenefit", op: "benefitsGet", product: "Benefit" },
  { name: "ListBenefits", op: "benefitsList", product: "Benefit" },
  { name: "ListBenefitFiles", op: "benefitsFiles", product: "Benefit" },
  { name: "ListGrantsOfBenefit", op: "benefitsGrants", product: "Benefit" },
  { name: "GrantBenefit", op: "benefitGrantsCreate", product: "Benefit" },
  { name: "ListBenefitGrants", op: "benefitGrantsList", product: "Benefit" },
  { name: "UpdateBenefitGrant", op: "benefitGrantsUpdate", product: "Benefit" },
  { name: "RevokeBenefitGrant", op: "benefitGrantsRevoke", product: "Benefit" },
  { name: "GetOrganization", op: "organizationsGet", product: "Organization" },

  // Customers
  {
    name: "CreateCustomer",
    op: "customersCreate",
    product: "Customer",
    example: `const createCustomer = yield* Polar.CreateCustomer();

// on sign-up: create the Polar customer keyed by your user id
const customer = yield* createCustomer({
  body: { email, name, external_id: userId },
});`,
  },
  { name: "GetCustomer", op: "customersGet", product: "Customer" },
  { name: "GetCustomerByExternalId", op: "customersGetExternal", product: "Customer" },
  { name: "UpdateCustomer", op: "customersUpdate", product: "Customer" },
  { name: "UpdateCustomerByExternalId", op: "customersUpdateExternal", product: "Customer" },
  { name: "DeleteCustomer", op: "customersDelete", product: "Customer" },
  { name: "DeleteCustomerByExternalId", op: "customersDeleteExternal", product: "Customer" },
  { name: "ListCustomers", op: "customersList", product: "Customer" },
  { name: "GetCustomerState", op: "customersGetState", product: "Customer" },
  {
    name: "GetCustomerStateByExternalId",
    op: "customersGetStateExternal",
    product: "Customer",
    example: `const customerState = yield* Polar.GetCustomerStateByExternalId();

// gate a feature on an entitlement
const state = yield* customerState({ external_id: userId });
const hasSso = state.granted_benefits.some((grant) => grant.benefit_id === sso.id);`,
  },
  { name: "ListCustomerPaymentMethods", op: "customersListPaymentMethods", product: "Customer" },
  {
    name: "ListCustomerPaymentMethodsByExternalId",
    op: "customersListPaymentMethodsExternal",
    product: "Customer",
  },
  {
    name: "CreateCustomerSession",
    op: "customerSessionsCreate",
    product: "Customer",
    example: `const createSession = yield* Polar.CreateCustomerSession();

// send the signed-in user to their customer portal
const session = yield* createSession({
  body: { external_customer_id: userId, return_url: "https://example.com/account" },
});
// redirect to session.customer_portal_url`,
  },
  { name: "ListCustomerMembers", op: "customersMembersList", product: "Customer" },
  {
    name: "ListCustomerMembersByExternalId",
    op: "customersMembersListExternal",
    product: "Customer",
  },
  { name: "CreateCustomerMember", op: "customersMembersCreate", product: "Customer" },
  {
    name: "CreateCustomerMemberByExternalId",
    op: "customersMembersCreateExternal",
    product: "Customer",
  },
  { name: "GetCustomerMember", op: "customersMembersGet", product: "Customer" },
  {
    name: "GetCustomerMemberByExternalId",
    op: "customersMembersGetExternal",
    product: "Customer",
  },
  { name: "UpdateCustomerMember", op: "customersMembersUpdate", product: "Customer" },
  {
    name: "UpdateCustomerMemberByExternalId",
    op: "customersMembersUpdateExternal",
    product: "Customer",
  },
  { name: "DeleteCustomerMember", op: "customersMembersDelete", product: "Customer" },
  {
    name: "DeleteCustomerMemberByExternalId",
    op: "customersMembersDeleteExternal",
    product: "Customer",
  },
  { name: "AssignSeat", op: "customerSeatsAssignSeat", product: "Customer" },
  { name: "ListSeats", op: "customerSeatsListSeats", product: "Customer" },
  { name: "RevokeSeat", op: "customerSeatsRevokeSeat", product: "Customer" },
  { name: "ResendSeatInvitation", op: "customerSeatsResendInvitation", product: "Customer" },

  // Subscriptions and orders
  { name: "CreateSubscription", op: "subscriptionsCreate", product: "Subscription" },
  { name: "GetSubscription", op: "subscriptionsGet", product: "Subscription" },
  {
    name: "ListSubscriptions",
    op: "subscriptionsList",
    product: "Subscription",
    example: `const listSubscriptions = yield* Polar.ListSubscriptions();

const page = yield* listSubscriptions({ external_customer_id: userId, active: true });
const plan = page.items[0]?.product.name;`,
  },
  { name: "UpdateSubscription", op: "subscriptionsUpdate", product: "Subscription" },
  { name: "RevokeSubscription", op: "subscriptionsRevoke", product: "Subscription" },
  { name: "CreateOrder", op: "ordersCreate", product: "Order" },
  { name: "GetOrder", op: "ordersGet", product: "Order" },
  { name: "ListOrders", op: "ordersList", product: "Order" },
  { name: "UpdateOrder", op: "ordersUpdate", product: "Order" },
  { name: "ExportOrders", op: "ordersExport", product: "Order" },
  { name: "FinalizeOrder", op: "ordersFinalize", product: "Order" },
  { name: "GenerateOrderInvoice", op: "ordersGenerateInvoice", product: "Order" },
  { name: "GetOrderInvoice", op: "ordersInvoice", product: "Order" },
  { name: "GetOrderReceipt", op: "ordersReceipt", product: "Order" },
  { name: "GetPayment", op: "paymentsGet", product: "Order" },
  { name: "ListPayments", op: "paymentsList", product: "Order" },
  { name: "CreateRefund", op: "refundsCreate", product: "Order" },
  { name: "ListRefunds", op: "refundsList", product: "Order" },
  { name: "GetDispute", op: "disputesGet", product: "Order" },
  { name: "ListDisputes", op: "disputesList", product: "Order" },
  { name: "AcceptDispute", op: "disputesAccept", product: "Order" },

  // License keys
  {
    name: "ValidateLicenseKey",
    op: "licenseKeysValidate",
    product: "License Key",
    example: `const validate = yield* Polar.ValidateLicenseKey();

// in your app's license check endpoint
const result = yield* validate({ key, organization_id: organizationId });
// result.status === "granted"`,
  },
  { name: "ActivateLicenseKey", op: "licenseKeysActivate", product: "License Key" },
  { name: "DeactivateLicenseKey", op: "licenseKeysDeactivate", product: "License Key" },
  { name: "GetLicenseKey", op: "licenseKeysGet", product: "License Key" },
  { name: "ListLicenseKeys", op: "licenseKeysList", product: "License Key" },
  { name: "UpdateLicenseKey", op: "licenseKeysUpdate", product: "License Key" },
  { name: "RotateLicenseKey", op: "licenseKeysRotate", product: "License Key" },
  { name: "GetLicenseKeyActivation", op: "licenseKeysGetActivation", product: "License Key" },

  // Files and webhooks
  { name: "CreateFile", op: "filesCreate", product: "File" },
  { name: "CompleteFileUpload", op: "filesUploaded", product: "File" },
  { name: "UpdateFile", op: "filesUpdate", product: "File" },
  { name: "DeleteFile", op: "filesDelete", product: "File" },
  { name: "ListFiles", op: "filesList", product: "File" },
  { name: "ListWebhookDeliveries", op: "webhooksListWebhookDeliveries", product: "Webhook" },
  { name: "RedeliverWebhookEvent", op: "webhooksRedeliverWebhookEvent", product: "Webhook" },
];

const root = path.resolve(import.meta.dirname, "..");
const specPath = path.resolve(
  root,
  "../../submodules/distilled/packages/polar/specs/spec-mirror-polar/specs/openapi.json",
);
const spec = JSON.parse(fs.readFileSync(specPath, "utf8")) as {
  paths: Record<
    string,
    Record<
      string,
      {
        operationId?: string;
        description?: string;
        summary?: string;
        parameters?: Array<{ name: string; in: string; required?: boolean }>;
      }
    >
  >;
};

const camel = (operationId: string) =>
  operationId
    .split(/[:_-]/)
    .filter(Boolean)
    .map((part, i) => (i === 0 ? part : part[0]!.toUpperCase() + part.slice(1)))
    .join("");

const operations = new Map<
  string,
  { description: string; summary: string; pathParams: string[] }
>();
for (const methods of Object.values(spec.paths)) {
  for (const operation of Object.values(methods)) {
    if (typeof operation !== "object" || operation?.operationId === undefined) continue;
    operations.set(camel(operation.operationId), {
      description: operation.description ?? "",
      summary: operation.summary ?? "",
      pathParams: (operation.parameters ?? []).filter((p) => p.in === "path").map((p) => p.name),
    });
  }
}

const sentence = (text: string) => {
  const trimmed = text.trim().replace(/\s+/g, " ");
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

const lowerFirst = (s: string) => s[0]!.toLowerCase() + s.slice(1);

const placeholder = (param: string) =>
  param === "id" ? "id" : param.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

for (const row of BINDINGS) {
  const info = operations.get(row.op);
  if (info === undefined) throw new Error(`${row.name}: no operation ${row.op} in the spec`);
  const [prose, scopesPart] = info.description.split("**Scopes**");
  const scopes = [...(scopesPart ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
  const summary = sentence(prose?.trim() ? prose : info.summary);
  const variable = lowerFirst(row.name);
  const args = info.pathParams.length
    ? `{ ${info.pathParams.map((p) => (placeholder(p) === p ? p : `${p}: ${placeholder(p)}`)).join(", ")} }`
    : "{}";
  const example =
    row.example ??
    `const ${variable} = yield* Polar.${row.name}();

const result = yield* ${variable}(${args});`;
  const docExample = example
    .split("\n")
    .map((line) => (line.length ? ` * ${line}` : " *"))
    .join("\n");
  const scopeLine = scopes.length
    ? `The deploy's organization access token needs ${scopes.map((s) => `\`${s}\``).join(" or ")}.`
    : "";

  fs.writeFileSync(
    path.join(root, "src", `${row.name}.ts`),
    `// Generated by scripts/generate-bindings.ts; edit the table there, not this file.
import type { ${row.op} } from "@distilled.cloud/polar";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { BoundOperation } from "./PolarBindings.ts";

/**
 * ${summary.split("\n").join("\n * ")}
 *
 * Calls \`${row.op}\` with the host's Polar credentials. ${scopeLine}
 *
 * ### ${row.name.replace(/([a-z])([A-Z])/g, "$1 $2")}
 * **Example:** From a Worker or Lambda
 * \`\`\`typescript
${docExample}
 * \`\`\`
 *
 * @binding
 * @product ${row.product}
 */
export interface ${row.name} extends Binding.Service<
  ${row.name},
  "Polar.${row.name}",
  () => Effect.Effect<BoundOperation<typeof ${row.op}>>
> {}

export const ${row.name} = Binding.Service<${row.name}>("Polar.${row.name}");
`,
  );

  fs.writeFileSync(
    path.join(root, "src", `${row.name}Http.ts`),
    `// Generated by scripts/generate-bindings.ts; edit the table there, not this file.
import { ${row.op} } from "@distilled.cloud/polar";
import * as Layer from "effect/Layer";
import { ${row.name} } from "./${row.name}.ts";
import { makeOperationBinding } from "./PolarBindings.ts";

/**
 * {@link ${row.name}} over Polar's HTTP API; works on any host. Provide it on
 * the Worker or Function Effect.
 *
 * @layer
 * @product ${row.product}
 * @provides Polar.${row.name}
 */
export const ${row.name}Http = Layer.effect(
  ${row.name},
  makeOperationBinding("Polar.${row.name}", ${row.op}),
);
`,
  );
}

const index = path.join(root, "src", "Bindings.ts");
fs.writeFileSync(
  index,
  `// Generated by scripts/generate-bindings.ts.
${BINDINGS.map((row) => `export * from "./${row.name}.ts";\nexport * from "./${row.name}Http.ts";`).join("\n")}
`,
);
console.log(`wrote ${BINDINGS.length} bindings`);
