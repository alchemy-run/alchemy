import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Polar from "@alchemy.run/polar";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/**
 * An API sold as a monthly plan: $10 a month plus half a cent per call,
 * with single sign-on for paying customers.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // The catalog, deployed with the Worker.
    const apiCalls = yield* Polar.Meter("ApiCalls", {
      name: "API calls",
      filter: {
        conjunction: "and",
        clauses: [{ property: "name", operator: "eq", value: "api_call" }],
      },
      aggregation: { func: "count" },
    });
    const sso = yield* Polar.Benefit("Sso", {
      type: "feature_flag",
      description: "Single sign-on",
    });
    const pro = yield* Polar.Product("Pro", {
      name: "Pro",
      recurringInterval: "month",
      prices: [
        { amountType: "fixed", priceAmount: 1000 },
        { amountType: "metered_unit", meterId: apiCalls.id, unitAmount: "0.5" },
      ],
      benefits: [sso.id],
    });
    const productId = yield* pro.id;
    const ssoId = yield* sso.id;

    // What the Worker calls at runtime.
    const createCustomer = yield* Polar.CreateCustomer();
    const deleteCustomer = yield* Polar.DeleteCustomerByExternalId();
    const createCheckout = yield* Polar.CreateCheckout();
    const ingest = yield* Polar.IngestEvents();
    const customerState = yield* Polar.GetCustomerStateByExternalId();

    // Polar → app.
    yield* Polar.consumeEvents(
      { events: ["order.paid", "subscription.canceled"] },
      Effect.fn(function* (event) {
        yield* Effect.log(`Polar: ${event.type}`);
      }),
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        const user = url.searchParams.get("user") ?? "";

        // POST /signup?user=…&email=… creates the customer, keyed by your user id.
        if (url.pathname === "/signup" && request.method === "POST") {
          const customer = yield* createCustomer({
            body: { email: url.searchParams.get("email") ?? "", external_id: user },
          });
          return yield* HttpServerResponse.json({ id: customer.id }, { status: 201 });
        }

        // POST /checkout?user=… starts a checkout for the plan.
        if (url.pathname === "/checkout" && request.method === "POST") {
          const checkout = yield* createCheckout({
            body: { products: [yield* productId], external_customer_id: user },
          });
          return yield* HttpServerResponse.json({ url: checkout.url });
        }

        // POST /call?user=… is a billable API call.
        if (url.pathname === "/call" && request.method === "POST") {
          const result = yield* ingest({
            events: [{ name: "api_call", external_customer_id: user }],
          });
          return yield* HttpServerResponse.json({ inserted: result.inserted });
        }

        // GET /entitled?user=… says whether the user has single sign-on.
        if (url.pathname === "/entitled") {
          const state = yield* customerState({ external_id: user });
          const id = yield* ssoId;
          return yield* HttpServerResponse.json({
            sso: state.granted_benefits.some((grant) => grant.benefit_id === id),
          });
        }

        // DELETE /customer?user=… removes the customer.
        if (url.pathname === "/customer" && request.method === "DELETE") {
          yield* deleteCustomer({ external_id: user });
          return HttpServerResponse.empty({ status: 204 });
        }

        return HttpServerResponse.text("Polar usage billing example");
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Polar.CreateCustomerHttp,
        Polar.DeleteCustomerByExternalIdHttp,
        Polar.CreateCheckoutHttp,
        Polar.IngestEventsHttp,
        Polar.GetCustomerStateByExternalIdHttp,
        Polar.ConsumeEventsLive,
      ),
    ),
  ),
) {}
