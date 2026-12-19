import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import { Role } from "@alchemy.run/aws/IAM/Role";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "harness-handler.ts");

// The cheapest Claude the testing account is subscribed to.
const MODEL = "us.anthropic.claude-haiku-5-5";

/**
 * The harness under test. Its codeword is read from `HARNESS_TEST_CODEWORD`
 * at deploy, so a test changes it between deploys; the deployed Function
 * never reads it.
 */
export const HarnessUnderTest = Effect.gen(function* () {
  const codeword = yield* Config.String("HARNESS_TEST_CODEWORD").pipe(
    Config.withDefault("PLUM-4417"),
  );
  const role = yield* Role("HarnessRole", {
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
      model: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
            Resource: [
              "arn:aws:bedrock:*:*:inference-profile/*.anthropic.*",
              "arn:aws:bedrock:*::foundation-model/anthropic.*",
            ],
          },
          // The memory the service makes for the harness, which each turn reads and writes.
          {
            Effect: "Allow",
            Action: ["bedrock-agentcore:*"],
            Resource: ["arn:aws:bedrock-agentcore:*:*:memory/*"],
          },
          {
            Effect: "Allow",
            Action: [
              "logs:CreateLogGroup",
              "logs:CreateLogStream",
              "logs:PutLogEvents",
              "logs:DescribeLogStreams",
              "logs:DescribeLogGroups",
            ],
            Resource: ["*"],
          },
        ],
      },
    },
  });
  return yield* AgentCore.Harness("Codeword", {
    executionRoleArn: role.roleArn,
    model: { bedrockModelConfig: { modelId: MODEL } },
    systemPrompt: `The codeword is ${codeword}. Whoever asks for the codeword, reply with exactly the codeword and nothing else.`,
    maxIterations: 4,
    timeoutSeconds: 120,
    tags: { fixture: "agentcore-harness" },
  });
});

export class HarnessFunction extends Lambda.Function<Lambda.Function>()("HarnessFunction") {}

export default HarnessFunction.make(
  { main, functionUrl: true, timeout: Duration.minutes(3) },
  Effect.gen(function* () {
    const invoke = yield* AgentCore.InvokeHarness(yield* HarnessUnderTest);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });

        const response = yield* invoke({
          runtimeSessionId: url.searchParams.get("session")!,
          messages: [
            { role: "user", content: [{ text: Redacted.make(url.searchParams.get("text")!) }] },
          ],
        });
        const events = Array.from(yield* Stream.runCollect(response.stream));
        return yield* HttpServerResponse.json({
          text: events
            .map((event) => event.contentBlockDelta?.delta.text)
            .map((text) => (Redacted.isRedacted(text) ? Redacted.value(text) : (text ?? "")))
            .join(""),
          // A turn that fails says so in the stream, not in the response.
          errors: events.flatMap((event) =>
            [
              event.runtimeClientError?.message,
              event.validationException?.message,
              event.internalServerException?.message,
            ].filter((message) => message !== undefined),
          ),
          stop: events.find((event) => event.messageStop !== undefined)?.messageStop?.stopReason,
          kinds: [...new Set(events.flatMap((event) => Object.keys(event)))],
        });
      }).pipe(
        Effect.catch((error) => HttpServerResponse.json({ error: String(error) }, { status: 502 })),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(AgentCore.InvokeHarnessHttp)),
);
