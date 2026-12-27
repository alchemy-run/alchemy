import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GCP from "@alchemy.run/gcp";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { converses } from "./converses.ts";
import VertexSessions from "./fixtures/claude-sessions/VertexAI.ts";

const providers = Layer.mergeAll(GCP.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "VertexSessionsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* VertexSessions;
    return { url: worker.url.as<string>() };
  }),
);

// Claude has to be enabled for the project in Model Garden, under Anthropic's
// terms. `GCP/AIPlatform/CreateMessage.test.ts` runs without it.
describe.skipIf(!process.env.GCP_TEST_CLAUDE)(
  "Claude on Vertex AI",
  { tags: ["provider:gcp", "provider:gcp:aiplatform", "provider:cloudflare", "live"] },
  () => {
    const stack = beforeAll(deploy(Stack), { timeout: 600_000 });
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

    for (const harness of ["pi", "opencode"] as const) {
      test(
        `a session on ${harness} calls its tools and reads the prompt cache`,
        Effect.gen(function* () {
          const { url } = yield* stack;
          yield* converses(`${url}/${harness}/claude`);
        }),
        { timeout: 240_000 },
      );
    }
  },
);
