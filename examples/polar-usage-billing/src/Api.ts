import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Polar from "@alchemy.run/polar";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/**
 * An AI API sold as a Polar plan: $20 a month with 100,000 tokens included,
 * then $0.00002 a token.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Part 1: meter the tokens each user spends.
    const aiTokens = yield* Polar.Meter("AiTokens", {
      name: "AI tokens",
      filter: {
        conjunction: "and",
        clauses: [{ property: "name", operator: "eq", value: "ai_usage" }],
      },
      aggregation: { func: "sum", property: "total_tokens" },
    });

    // Part 2: the plan, with 100,000 tokens a month included.
    const includedTokens = yield* Polar.Benefit("AiTokensMonthly", {
      type: "meter_credit",
      description: "100,000 AI tokens per month",
      meterId: aiTokens.id,
      units: 100_000,
      rollover: false,
    });
    const pro = yield* Polar.Product("Pro", {
      name: "Pro",
      recurringInterval: "month",
      prices: [
        { amountType: "fixed", priceAmount: 2000 },
        // Cents per token: 0.002¢ is $0.00002.
        { amountType: "metered_unit", meterId: aiTokens.id, unitAmount: "0.002" },
      ],
      benefits: [includedTokens.id],
    });
    const productId = yield* pro.id;
    const meterId = yield* aiTokens.id;

    // Part 3: customers, checkout and the customer portal.
    const createCustomer = yield* Polar.CreateCustomer();
    const deleteCustomer = yield* Polar.DeleteCustomerByExternalId();
    const createCheckout = yield* Polar.CreateCheckout();
    const createSession = yield* Polar.CreateCustomerSession();

    // Part 1 and 4: report usage, and gate it on the customer's state.
    const ingest = yield* Polar.IngestEvents();
    const customerState = yield* Polar.GetCustomerStateByExternalId();

    // Part 4: keep a copy of each user's plan, updated by Polar.
    const plans = yield* Cloudflare.KV.Namespace("Plans");
    const kv = yield* Cloudflare.KV.ReadWriteNamespace(plans);
    yield* Polar.consumeEvents(
      { events: ["customer.state_changed"] },
      Effect.fn(function* (event) {
        const state = event.data as {
          external_id: string | null;
          active_subscriptions: unknown[];
        };
        if (state.external_id === null) return;
        const plan = state.active_subscriptions.length > 0 ? "pro" : "free";
        yield* kv.put(`plan:${state.external_id}`, plan).pipe(Effect.orDie);
      }),
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        const user = url.searchParams.get("user") ?? "";

        // POST /signup?user=…&email=… creates the Polar customer for a user.
        if (url.pathname === "/signup" && request.method === "POST") {
          const customer = yield* createCustomer({
            body: { email: url.searchParams.get("email") ?? "", external_id: user },
          });
          return yield* HttpServerResponse.json({ id: customer.id }, { status: 201 });
        }

        // POST /checkout?user=… starts a checkout for the Pro plan.
        if (url.pathname === "/checkout" && request.method === "POST") {
          const checkout = yield* createCheckout({
            body: {
              products: [yield* productId],
              external_customer_id: user,
              success_url: `${url.origin}/billing?checkout_id={CHECKOUT_ID}`,
            },
          });
          return yield* HttpServerResponse.json({ url: checkout.url });
        }

        // POST /generate?user=…&tokens=… spends tokens, unless none are left.
        if (url.pathname === "/generate" && request.method === "POST") {
          const state = yield* customerState({ external_id: user });
          const id = yield* meterId;
          const meter = state.active_meters.find((m) => m.meter_id === id);
          if (meter === undefined || meter.balance <= 0) {
            return yield* HttpServerResponse.json({ error: "no tokens left" }, { status: 402 });
          }
          const tokens = Number(url.searchParams.get("tokens") ?? "0");
          const result = yield* ingest({
            events: [
              {
                name: "ai_usage",
                external_customer_id: user,
                metadata: { model: "my-model", total_tokens: tokens },
              },
            ],
          });
          return yield* HttpServerResponse.json({ inserted: result.inserted });
        }

        // GET /usage?user=… reports tokens used and left.
        if (url.pathname === "/usage") {
          const state = yield* customerState({ external_id: user });
          const id = yield* meterId;
          const meter = state.active_meters.find((m) => m.meter_id === id);
          return yield* HttpServerResponse.json({
            used: meter?.consumed_units ?? 0,
            left: meter?.balance ?? 0,
          });
        }

        // GET /plan?user=… reads the plan the webhook stored.
        if (url.pathname === "/plan") {
          const plan = yield* kv.get(`plan:${user}`).pipe(Effect.orDie);
          return yield* HttpServerResponse.json({ plan: plan ?? "free" });
        }

        // POST /portal?user=… sends the user to Polar's customer portal.
        if (url.pathname === "/portal" && request.method === "POST") {
          const session = yield* createSession({
            body: { external_customer_id: user, return_url: `${url.origin}/billing` },
          });
          return yield* HttpServerResponse.json({ url: session.customer_portal_url });
        }

        // DELETE /customer?user=… removes the customer.
        if (url.pathname === "/customer" && request.method === "DELETE") {
          // Deleting a customer who doesn't exist is fine.
          yield* deleteCustomer({ external_id: user }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
          return HttpServerResponse.empty({ status: 204 });
        }

        return HttpServerResponse.text("Polar usage billing example");
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.KV.ReadWriteNamespaceBinding,
        Polar.CreateCustomerHttp,
        Polar.DeleteCustomerByExternalIdHttp,
        Polar.CreateCheckoutHttp,
        Polar.CreateCustomerSessionHttp,
        Polar.IngestEventsHttp,
        Polar.GetCustomerStateByExternalIdHttp,
        Polar.ConsumeEventsLive,
      ),
    ),
  ),
) {}
