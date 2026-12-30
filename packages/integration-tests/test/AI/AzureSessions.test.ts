import * as Azure from "@alchemy.run/azure";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { converses } from "./converses.ts";
import AzureSessions, { Deployment } from "./fixtures/model-sessions/Azure.ts";

const providers = Layer.mergeAll(Azure.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "AzureSessionsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* Deployment;
    const worker = yield* AzureSessions;
    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 600_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 600_000 });

describe(
  "GPT on Azure",
  { tags: ["provider:azure", "provider:azure:cognitiveservices", "provider:cloudflare", "live"] },
  () => {
    for (const harness of ["pi", "opencode"] as const) {
      test(
        `a session on ${harness} calls its tools and reads the prompt cache`,
        Effect.gen(function* () {
          const { url } = yield* stack;
          // Azure takes a few minutes to apply a new role.
          yield* converses(`${url}/${harness}/gpt`, 72);
        }),
        { timeout: 600_000 },
      );
    }
  },
);
