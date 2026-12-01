import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import { Role } from "@alchemy.run/aws/IAM/Role";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "payments-handler.ts");

export class AgentCorePaymentsFunction extends Lambda.Function<Lambda.Function>()(
  "AgentCorePaymentsFunction",
) {}

/**
 * Answer with the operation's result, or with its typed error tag and
 * message, so the suite asserts on the tag the binding surfaced.
 */
const respond = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.map((ok) => ({ ok })),
    Effect.catch((error) =>
      Effect.succeed({
        error: error._tag,
        message: String((error as { message?: unknown }).message ?? ""),
      }),
    ),
    Effect.flatMap((body) => HttpServerResponse.json(body)),
  );

export default AgentCorePaymentsFunction.make(
  {
    main,
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    const role = yield* Role("PaymentsRole", {
      assumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "bedrock-agentcore.amazonaws.com" },
            Action: ["sts:AssumeRole"],
          },
        ],
      },
      inlinePolicies: {
        "workload-identity": {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: [
                "bedrock-agentcore:CreateWorkloadIdentity",
                "bedrock-agentcore:GetWorkloadIdentity",
                "bedrock-agentcore:UpdateWorkloadIdentity",
                "bedrock-agentcore:DeleteWorkloadIdentity",
                "bedrock-agentcore:TagResource",
                "bedrock-agentcore:UntagResource",
              ],
              Resource: ["*"],
            },
          ],
        },
      },
    });
    const payments = yield* AgentCore.PaymentManager("TestPayments", {
      roleArn: role.roleArn,
    });

    const createPaymentIntent = yield* AgentCore.CreatePaymentIntent(payments);
    const getPaymentIntent = yield* AgentCore.GetPaymentIntent(payments);
    const createBuyerApprovalUrl = yield* AgentCore.CreateBuyerApprovalUrl(payments);
    const initiatePaymentIntent = yield* AgentCore.InitiatePaymentIntent(payments);
    const authorizePaymentIntent = yield* AgentCore.AuthorizePaymentIntent(payments);
    const capturePaymentIntent = yield* AgentCore.CapturePaymentIntent(payments);
    const cancelPaymentIntent = yield* AgentCore.CancelPaymentIntent(payments);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const pathname = url.pathname;
        const userId = "alchemy-test-user";
        const paymentIntentId = url.searchParams.get("paymentIntentId") ?? "";

        if (request.method === "GET" && pathname === "/health") {
          return yield* HttpServerResponse.json({ ok: true });
        }

        if (request.method === "POST" && pathname === "/intents") {
          return yield* respond(
            createPaymentIntent({
              userId,
              paymentConnectorId: url.searchParams.get("paymentConnectorId") ?? "",
              captureStrategy: "FUTURE",
              checkoutDetails: {
                merchant: { name: "Alchemy Test Merchant" },
                totalAmount: { value: "1.00", currency: "USD" },
              },
            }).pipe(
              Effect.map((r) => ({
                paymentIntentId: r.paymentIntent.paymentIntentId,
                status: r.paymentIntent.status,
              })),
            ),
          );
        }

        if (request.method === "GET" && pathname === "/intents") {
          return yield* respond(
            getPaymentIntent({ userId, paymentIntentId }).pipe(
              Effect.map((r) => ({ status: r.paymentIntent.status })),
            ),
          );
        }

        if (request.method === "POST" && pathname === "/intents/approval-url") {
          return yield* respond(
            createBuyerApprovalUrl({
              userId,
              paymentIntentId,
              parentOrigin: "https://example.com",
            }).pipe(
              Effect.map((r) => ({
                hasUrl:
                  (Redacted.isRedacted(r.buyerApprovalUrl)
                    ? Redacted.value(r.buyerApprovalUrl)
                    : r.buyerApprovalUrl
                  ).length > 0,
              })),
            ),
          );
        }

        if (request.method === "POST" && pathname === "/intents/initiate") {
          return yield* respond(
            initiatePaymentIntent({ userId, paymentIntentId }).pipe(
              Effect.map((r) => ({ partnerIntentReference: r.partnerIntentReference })),
            ),
          );
        }

        // The suite only ever sends these two an intent id that doesn't
        // exist: a real intent would authorize or capture a real payment.
        if (request.method === "POST" && pathname === "/intents/authorize") {
          return yield* respond(
            authorizePaymentIntent({ userId, paymentIntentId }).pipe(
              Effect.map((r) => ({ status: r.paymentIntent.status })),
            ),
          );
        }
        if (request.method === "POST" && pathname === "/intents/capture") {
          return yield* respond(
            capturePaymentIntent({ userId, paymentIntentId }).pipe(
              Effect.map((r) => ({ status: r.paymentIntent.status })),
            ),
          );
        }

        if (request.method === "POST" && pathname === "/intents/cancel") {
          return yield* respond(
            cancelPaymentIntent({ userId, paymentIntentId }).pipe(
              Effect.map((r) => ({ status: r.paymentIntent.status })),
            ),
          );
        }

        return yield* HttpServerResponse.json({ error: "Not found" }, { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        AgentCore.CreatePaymentIntentHttp,
        AgentCore.GetPaymentIntentHttp,
        AgentCore.CreateBuyerApprovalUrlHttp,
        AgentCore.InitiatePaymentIntentHttp,
        AgentCore.AuthorizePaymentIntentHttp,
        AgentCore.CapturePaymentIntentHttp,
        AgentCore.CancelPaymentIntentHttp,
      ),
    ),
  ),
);
