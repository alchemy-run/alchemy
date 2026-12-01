import type * as appmonetization from "@distilled.cloud/aws/appmonetization";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { App } from "./App.ts";

export interface GetEntitlementDecisionRequest extends Omit<
  appmonetization.GetEntitlementDecisionRequest,
  "appId"
> {}

/**
 * Runtime binding for `appmonetization:GetEntitlementDecision`: asks whether
 * a user of an {@link App} may take an action, and why. The decision is
 * `ALLOW` or `DENY`, with the user's plan and the usage left on each metric
 * the action counts toward.
 *
 * Send the same `eventType`, `quantity` and `properties` you will send on the
 * event with `PutEvent`: the check applies the rules `PutEvent` applies to
 * that event. A user with no subscription is put on the app's default plan on
 * their first check.
 *
 * Bind it to an app inside a function runtime to get a callable that injects
 * the `appId`. The binding grants the host
 * `appmonetization:GetEntitlementDecision` on the app. Provide the
 * `GetEntitlementDecisionHttp` layer on the Function to implement it.
 *
 * ### Checking entitlement
 * **Example:** Check before doing the work, then record the usage
 * ```typescript
 * export class Api extends AWS.Lambda.Function<AWS.Lambda.Function>()("Api") {}
 *
 * export default Api.make(
 *   { main: import.meta.url, functionUrl: true },
 *   Effect.gen(function* () {
 *     const app = yield* AWS.AppMonetization.App("Riddles");
 *
 *     const getEntitlementDecision = yield* AWS.AppMonetization.GetEntitlementDecision(app);
 *     const putEvent = yield* AWS.AppMonetization.PutEvent(app);
 *
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const event = {
 *           userId: "user-123",
 *           eventType: "riddle.solved",
 *           quantity: "1",
 *           scope: "sandbox",
 *         } as const;
 *         const { decision, reason } = yield* getEntitlementDecision(event);
 *         if (decision === "DENY") {
 *           return yield* HttpServerResponse.json({ reason }, { status: 402 });
 *         }
 *         yield* putEvent({ ...event, timestamp: new Date() });
 *         return HttpServerResponse.text("solved");
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(
 *       Layer.mergeAll(
 *         AWS.AppMonetization.GetEntitlementDecisionHttp,
 *         AWS.AppMonetization.PutEventHttp,
 *       ),
 *     ),
 *   ),
 * );
 * ```
 *
 * @binding
 */
export interface GetEntitlementDecision extends Binding.Service<
  GetEntitlementDecision,
  "AWS.AppMonetization.GetEntitlementDecision",
  (
    app: App,
  ) => Effect.Effect<
    (
      request: GetEntitlementDecisionRequest,
    ) => Effect.Effect<
      appmonetization.GetEntitlementDecisionResponse,
      appmonetization.GetEntitlementDecisionError
    >
  >
> {}

export const GetEntitlementDecision = Binding.Service<GetEntitlementDecision>(
  "AWS.AppMonetization.GetEntitlementDecision",
);
