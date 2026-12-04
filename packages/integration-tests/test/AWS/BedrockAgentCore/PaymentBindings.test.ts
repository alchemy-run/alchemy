import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import AgentCorePaymentsFunctionLive, { AgentCorePaymentsFunction } from "./payments-handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "AgentCorePaymentBindings");

// Lambda function URL cold-start (DNS, IAM propagation, init) can take
// well over 60s on a fresh deploy under parallel-suite load.
const readinessPolicy = Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(75)]);

let baseUrl: string;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

/** What the fixture answers: the operation's result or its typed error tag. */
interface Answer<A> {
  ok?: A;
  error?: string;
  message?: string;
}

// Retry transient 5xx from the fixture (cold re-init under load), and the
// AccessDeniedException a just-attached role policy answers until IAM has
// propagated it.
const call = <A>(request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status >= 500
        ? response.text.pipe(
            Effect.flatMap((body) =>
              Effect.fail(new TransientUpstream({ status: response.status, body })),
            ),
          )
        : response.json.pipe(Effect.map((json) => json as Answer<A>)),
    ),
    Effect.flatMap((answer) =>
      answer.error === "AccessDeniedException"
        ? Effect.fail(new TransientUpstream({ status: 403, body: answer.message ?? "" }))
        : Effect.succeed(answer),
    ),
    Effect.retry({
      while: (e) => e._tag === "TransientUpstream",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(8)]),
    }),
  );

// The payment manager under test has no payment connector, so no payment
// provider is attached and nothing here can charge anyone. The suite opens
// one intent, reads it, asks for its approval URL and cancels it. Initiating
// is refused because no buyer approved it, and the two operations that move
// money (authorize, capture) are only ever sent an id that was never issued.
const missingConnector = "alchemy-missing-connector-0000000000";
const missingIntent = "payment-intent-000000000000000";

let paymentIntentId: string;

describe.sequential(
  "BedrockAgentCore Payment Bindings",
  {
    tags: ["provider:aws", "provider:aws:bedrockagentcore", "provider:aws:lambda", "live"],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* AgentCorePaymentsFunction;
          }).pipe(Effect.provide(AgentCorePaymentsFunctionLive)),
        );

        expect(functionUrl).toBeTruthy();
        baseUrl = functionUrl!.replace(/\/+$/, "");

        yield* HttpClient.get(`${baseUrl}/health`).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.retry({ schedule: readinessPolicy }),
        );
      }),
      // Payment managers created at the same moment conflict and orphan a
      // workload identity, so creation is serialized across suites.
      { timeout: 420_000, exclusive: "aws:agentcore-payment-manager" },
    );

    afterAll(sharedStack.destroy(), { timeout: 420_000 });

    describe("CreatePaymentIntent", () => {
      test.provider("opens an intent", (_stack) =>
        Effect.gen(function* () {
          const answer = yield* call<{ paymentIntentId: string; status: string }>(
            HttpClientRequest.post(`${baseUrl}/intents?paymentConnectorId=${missingConnector}`),
          );
          expect(answer.ok?.status).toBe("CREATED");
          paymentIntentId = answer.ok!.paymentIntentId;
        }),
      );
    });

    describe("GetPaymentIntent", () => {
      test.provider("reads the intent", (_stack) =>
        Effect.gen(function* () {
          const answer = yield* call<{ status: string }>(
            HttpClientRequest.get(`${baseUrl}/intents?paymentIntentId=${paymentIntentId}`),
          );
          expect(answer.ok?.status).toBe("CREATED");
        }),
      );
    });

    describe("CreateBuyerApprovalUrl", () => {
      test.provider("creates an approval URL for the intent", (_stack) =>
        Effect.gen(function* () {
          const answer = yield* call<{ hasUrl: boolean }>(
            HttpClientRequest.post(
              `${baseUrl}/intents/approval-url?paymentIntentId=${paymentIntentId}`,
            ),
          );
          expect(answer.ok?.hasUrl).toBe(true);
        }),
      );
    });

    describe("InitiatePaymentIntent", () => {
      test.provider("refuses an intent the buyer hasn't approved", (_stack) =>
        Effect.gen(function* () {
          const answer = yield* call(
            HttpClientRequest.post(
              `${baseUrl}/intents/initiate?paymentIntentId=${paymentIntentId}`,
            ),
          );
          expect(answer.error).toBe("ConflictException");
          expect(answer.message).toContain("Buyer approval must be confirmed");
        }),
      );
    });

    describe("AuthorizePaymentIntent", () => {
      test.provider("refuses to authorize an intent that doesn't exist", (_stack) =>
        Effect.gen(function* () {
          const answer = yield* call(
            HttpClientRequest.post(`${baseUrl}/intents/authorize?paymentIntentId=${missingIntent}`),
          );
          expect(answer.error).toBe("ResourceNotFoundException");
        }),
      );
    });

    describe("CapturePaymentIntent", () => {
      test.provider("refuses to capture an intent that doesn't exist", (_stack) =>
        Effect.gen(function* () {
          const answer = yield* call(
            HttpClientRequest.post(`${baseUrl}/intents/capture?paymentIntentId=${missingIntent}`),
          );
          expect(answer.error).toBe("ResourceNotFoundException");
        }),
      );
    });

    describe("CancelPaymentIntent", () => {
      test.provider("cancels the intent", (_stack) =>
        Effect.gen(function* () {
          const answer = yield* call<{ status: string }>(
            HttpClientRequest.post(`${baseUrl}/intents/cancel?paymentIntentId=${paymentIntentId}`),
          );
          expect(answer.ok?.status).toBe("CANCELLED");
        }),
      );
    });
  },
);
