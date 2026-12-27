import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import { ProcessEnv } from "alchemy/Secrets/ProcessEnv";
import * as Effect from "effect/Effect";
import { converses } from "./converses.ts";
import GatewaySessions, { StoredKey } from "./fixtures/claude-sessions/AIGateway.ts";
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
    yield* StoredKey;
    const worker = yield* GatewaySessions;
    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 600_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

/** Who pays Anthropic, and the harnesses that is tried on. */
const cases = {
  own: ["the key the Worker sends", ["pi", "opencode"]],
  stored: ["the key the gateway keeps", ["pi", "opencode"]],
  billed: ["Cloudflare's Unified Billing", ["pi"]],
} as const;

describe(
  "Claude through an AI Gateway",
  { tags: ["provider:cloudflare", "provider:cloudflare:ai", "live"] },
  () => {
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
  },
);
