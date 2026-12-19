import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import AppMonetizationTestFunctionLive, {
  ALLOWANCE,
  AppMonetizationTestFunction,
} from "./fixtures/handler.ts";
import { pin } from "./testing.ts";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "AppMonetizationBindings");

// Lambda function URL cold-start (DNS, IAM propagation, init) can take well
// over 60s on a fresh deploy under parallel-suite load.
const readinessPolicy = Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(75)]);

class BindingCallFailed extends Data.TaggedError("BindingCallFailed")<{
  readonly message: string;
  readonly error?: string;
}> {}

let baseUrl: string;
let ids: { appId: string; metricId: string; planId: string };

type Result<A> = ({ ok: true } & A) | { ok: false; error: string; message: string };

/**
 * Call a fixture route and unwrap its typed result. A fresh role's first
 * calls can be refused until IAM propagates, so those are retried.
 */
const call = <A>(method: "GET" | "POST", pathname: string) =>
  Effect.gen(function* () {
    const response = yield* method === "GET"
      ? HttpClient.get(`${baseUrl}${pathname}`)
      : HttpClient.post(`${baseUrl}${pathname}`);
    if (response.status !== 200) {
      return yield* new BindingCallFailed({ message: `unexpected status ${response.status}` });
    }
    const body = (yield* response.json) as Result<A>;
    if (!body.ok) {
      return yield* new BindingCallFailed({ message: body.message, error: body.error });
    }
    return body;
  }).pipe(
    Effect.retry({
      while: (error) =>
        error._tag !== "BindingCallFailed" ||
        error.error === undefined ||
        error.error === "AccessDeniedException",
      schedule: Schedule.max([Schedule.exponential("1 second"), Schedule.recurs(8)]),
    }),
  );

type Decision = appmonetization.GetEntitlementDecisionResponse;

describe(
  "AppMonetization Bindings",
  { tags: ["provider:aws", "provider:aws:appmonetization", "provider:aws:lambda", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();

        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* AppMonetizationTestFunction;
          }).pipe(Effect.provide(AppMonetizationTestFunctionLive)),
        );

        expect(functionUrl).toBeTruthy();
        baseUrl = functionUrl!.replace(/\/+$/, "");

        ids = yield* HttpClient.get(`${baseUrl}/ids`).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? response.json
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.map((body) => body as typeof ids),
          Effect.retry({ schedule: readinessPolicy }),
        );
      }),
      { timeout: 240_000 },
    );

    afterAll(sharedStack.destroy(), { timeout: 120_000 });

    describe("GetEntitlementDecision", () => {
      test.provider(
        "allows a user within the plan's allowance and reports what is left",
        () =>
          Effect.gen(function* () {
            const decision = yield* call<Decision>("GET", "/entitlement?user=entitlement-user");
            expect(decision.decision).toBe("ALLOW");
            expect(decision.reason).toEqual({ category: "USAGE", code: "WITHIN_QUOTA" });
            // The first check puts the user on the sandbox's default plan.
            expect(decision.planId).toBe(ids.planId);
            expect(decision.metrics).toEqual([
              {
                metricId: ids.metricId,
                usedQuantity: 0,
                includedQuantity: ALLOWANCE,
                remainingQuantity: ALLOWANCE,
              },
            ]);

            // Out-of-band: the sandbox now holds that subscription.
            const subscription = yield* pin(
              appmonetization.getSubscription({
                appId: ids.appId,
                userId: "entitlement-user",
                scope: "sandbox",
              }),
            );
            expect(subscription.subscription.planId).toBe(ids.planId);
          }),
        { timeout: 120_000 },
      );
    });

    describe("PutEvent", () => {
      test.provider(
        "records usage that the metric counts, until the allowance is used up",
        () =>
          Effect.gen(function* () {
            const user = "event-user";
            // Each event is recorded under its token, so a retried request
            // counts once.
            for (let i = 0; i < ALLOWANCE; i++) {
              const event = yield* call<appmonetization.PutEventResponse>(
                "POST",
                `/events?user=${user}&token=${user}-${i}`,
              );
              expect(event.eventId).toBe(`${user}-${i}`);
              expect(event.status).toBe("ACCEPTED");
            }

            // Out-of-band: the metric counted both events for this user. The
            // window may not end in the future, so each read ends "now".
            const started = new Date(Date.now() - 60 * 60 * 1000);
            const usage = yield* Effect.suspend(() =>
              pin(
                appmonetization.getMetricUsage
                  .items({
                    appId: ids.appId,
                    userId: user,
                    startedAt: started,
                    endedAt: new Date(),
                    scope: "sandbox",
                  })
                  .pipe(Stream.runCollect),
              ),
            ).pipe(
              Effect.map((items) => Array.from(items)),
              Effect.repeat({
                schedule: Schedule.spaced("2 seconds"),
                until: (items) => items.some((item) => Number(item.quantity) >= ALLOWANCE),
                times: 20,
              }),
            );
            expect(usage).toEqual([{ metricId: ids.metricId, quantity: String(ALLOWANCE) }]);

            // The allowance throttles, so the next action is denied.
            const decision = yield* call<Decision>("GET", `/entitlement?user=${user}`).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("2 seconds"),
                until: (response) => response.decision === "DENY",
                times: 20,
              }),
            );
            expect(decision.decision).toBe("DENY");
            expect(decision.reason).toEqual({ category: "USAGE", code: "QUOTA_EXCEEDED" });
            expect(decision.metrics?.[0]?.remainingQuantity).toBe(0);
          }),
        { timeout: 120_000 },
      );
    });
  },
);
