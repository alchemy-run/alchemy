import * as AppMonetization from "@alchemy.run/aws/AppMonetization";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "handler.ts");

/** The event type the fixture's metric counts. */
export const EVENT_TYPE = "riddle.solved";

/** The riddles the fixture's free plan includes each month. */
export const ALLOWANCE = 2;

export class AppMonetizationTestFunction extends Lambda.Function<Lambda.Function>()(
  "AppMonetizationTestFunction",
) {}

export default AppMonetizationTestFunction.make(
  {
    main,
    functionUrl: true,
  },
  Effect.gen(function* () {
    const app = yield* AppMonetization.App("BindingsApp");
    const solved = yield* AppMonetization.Metric("BindingsSolved", {
      appId: app.appId,
      eventType: EVENT_TYPE,
      unitName: "riddles",
      function: "COUNT",
    });
    // Never published: the sandbox runs the draft, so no user can subscribe
    // and nothing is billed.
    const free = yield* AppMonetization.Plan("BindingsFree", {
      appId: app.appId,
      billingCycle: "MONTHLY",
      subscriptionPrice: { currencyCode: "USD", amount: "0" },
      includedQuotas: [
        {
          metricId: solved.metricId,
          flat: { includedQuantity: ALLOWANCE, overagePolicy: "NO_OVERAGE_THROTTLE" },
        },
      ],
    });

    const getEntitlementDecision = yield* AppMonetization.GetEntitlementDecision(app);
    const putEvent = yield* AppMonetization.PutEvent(app);

    const AppId = yield* app.appId;
    const MetricId = yield* solved.metricId;
    const PlanId = yield* free.planId;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const pathname = url.pathname;
        const userId = url.searchParams.get("user") ?? "anonymous";

        if (request.method === "GET" && pathname === "/ids") {
          return yield* HttpServerResponse.json({
            appId: yield* AppId,
            metricId: yield* MetricId,
            planId: yield* PlanId,
          });
        }

        // Errors come back as typed tags so the test can retry through IAM
        // propagation and report the exact failure on a terminal error.
        if (request.method === "GET" && pathname === "/entitlement") {
          const result = yield* getEntitlementDecision({
            userId,
            eventType: EVENT_TYPE,
            quantity: "1",
            scope: "sandbox",
          }).pipe(
            Effect.map((response) => ({ ok: true as const, ...response })),
            Effect.catch((error) =>
              Effect.succeed({ ok: false as const, error: error._tag, message: error.message }),
            ),
          );
          return yield* HttpServerResponse.json(result);
        }

        if (request.method === "POST" && pathname === "/events") {
          const result = yield* putEvent({
            userId,
            eventType: EVENT_TYPE,
            quantity: "1",
            timestamp: new Date(),
            // The caller's token makes a retried request count once.
            clientToken: url.searchParams.get("token") ?? undefined,
            scope: "sandbox",
          }).pipe(
            Effect.map((response) => ({ ok: true as const, ...response })),
            Effect.catch((error) =>
              Effect.succeed({ ok: false as const, error: error._tag, message: error.message }),
            ),
          );
          return yield* HttpServerResponse.json(result);
        }

        return yield* HttpServerResponse.json(
          { error: "Not found", method: request.method, pathname },
          { status: 404 },
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(AppMonetization.GetEntitlementDecisionHttp, AppMonetization.PutEventHttp),
    ),
  ),
);
