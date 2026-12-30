import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import { ProcessEnv } from "alchemy/Secrets/ProcessEnv";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import { converses } from "./converses.ts";
import GatewaySessions, { StoredKeys } from "./fixtures/model-sessions/AIGateway.ts";
import { AnthropicProfileKey } from "./profileKey.ts";

const providers = Cloudflare.providers();

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "GatewaySessionsStack",
  { providers, state: Alchemy.localState(), secrets: [ProcessEnv(), AnthropicProfileKey] },
  Effect.gen(function* () {
    yield* StoredKeys;
    const worker = yield* GatewaySessions;
    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 600_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

/** Who pays the provider, and the harnesses that is tried on. */
const cases = {
  own: ["the key the Worker sends", ["pi", "opencode"]],
  stored: ["the key the gateway keeps", ["pi", "opencode"]],
  billed: ["Cloudflare's Unified Billing", ["pi"]],
} as const;

const tags = ["provider:cloudflare", "provider:cloudflare:ai", "live"];

describe("GPT through an AI Gateway", { tags }, () => {
  for (const harness of ["pi", "opencode"] as const) {
    test(
      `with Cloudflare's Unified Billing, a session on ${harness} calls its tools and reads the prompt cache`,
      Effect.gen(function* () {
        const { url } = yield* stack;
        yield* converses(`${url}/${harness}/gpt-billed`);
      }),
      { timeout: 240_000 },
    );
  }

  // No run has an OpenAI key. OpenAI's refusal ends with the end of the key it
  // was sent, which is what says whose it was.
  for (const [payer, model, end] of [
    ["the key the Worker sends", "gpt-own", "-own"],
    ["the key the gateway keeps", "gpt-stored", "ored"],
  ] as const) {
    test(
      `${payer} is the one OpenAI is sent`,
      Effect.gen(function* () {
        const { url } = yield* stack;
        let attempt = 0;
        const refusal = yield* Effect.suspend(() =>
          HttpClient.post(`${url}/pi/${model}/try-${attempt++}`),
        ).pipe(
          Effect.flatMap((response) => response.text),
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (text) => text.includes("Incorrect API key"),
            times: 12,
          }),
        );
        expect(refusal).toMatch(new RegExp(`Incorrect API key provided: sk-alche\\*+${end}\\.`));
      }),
      { timeout: 240_000 },
    );
  }
});

describe("Claude through an AI Gateway", { tags }, () => {
  for (const [model, [payer, harnesses]] of Object.entries(cases)) {
    for (const harness of harnesses) {
      test(
        `with ${payer}, a session on ${harness} calls its tools and reads the prompt cache`,
        Effect.gen(function* () {
          const { url } = yield* stack;
          yield* converses(`${url}/${harness}/${model}`);
        }),
        { timeout: 240_000 },
      );
    }
  }
});
