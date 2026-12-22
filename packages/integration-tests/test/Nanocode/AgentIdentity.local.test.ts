import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api } from "@alchemy.run/nanocode";
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import StubAzureEgress from "./fixtures/StubAzureEgress.ts";
import StubBedrockEgress from "./fixtures/StubBedrockEgress.ts";

// A real runner sends its model requests to the identity egress Workers. Only
// the provider bindings are stubbed: Identity.unit.test.ts covers what they send.
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const token = Redacted.make("local-identity-token");
const models = {
  bedrock: { provider: "claude", model: "us.anthropic.claude-sonnet-5-5" },
  azure: { provider: "codex", model: "gpt-6.1-sol" },
} as const;

const Stack = Alchemy.Stack(
  "NanocodeAgentIdentityLocal",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const bedrock = yield* Agent("BedrockAgent", {
      ...models.bedrock,
      token,
      egress: { type: "service", worker: yield* StubBedrockEgress },
      workersDev: true,
    });
    const azure = yield* Agent("AzureAgent", {
      ...models.azure,
      token,
      egress: { type: "service", worker: yield* StubAzureEgress },
      workersDev: true,
    });
    return {
      bedrock: bedrock.runner.url.as<string>(),
      azure: azure.runner.url.as<string>(),
    };
  }),
);

const stack = beforeAll(Effect.andThen(destroy(Stack), deploy(Stack)), { timeout: 240_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

describe(
  "Nanocode Agent by its egress Worker's identity",
  { tags: ["local", "provider:nanocode", "provider:cloudflare"] },
  () => {
    for (const [backend, operation] of [
      ["bedrock", "messages"],
      ["azure", "responses"],
    ] as const)
      test(
        `a turn reaches ${backend} through its binding`,
        Effect.gen(function* () {
          const baseUrl = (yield* stack)[backend];
          const turn = { session: "identity", request_id: "first" };
          const answered = yield* Effect.gen(function* () {
            yield* Api.createTurn({ ...turn, ...models[backend], prompt: "hello" }).pipe(
              Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }),
            );
            return yield* Api.getTurn(turn).pipe(
              Effect.repeat({
                while: ({ status }) => ["queued", "running", "waiting"].includes(status),
                schedule: Schedule.min([
                  Schedule.exponential("500 millis"),
                  Schedule.spaced("5 seconds"),
                ]),
                times: 8,
              }),
            );
          }).pipe(Effect.provide(Api.fromToken({ baseUrl, token })));
          expect(answered, JSON.stringify(answered)).toMatchObject({
            status: "completed",
            ok: { message: `${backend} ${operation}` },
          });
        }),
        { timeout: 90_000 },
      );
  },
);
