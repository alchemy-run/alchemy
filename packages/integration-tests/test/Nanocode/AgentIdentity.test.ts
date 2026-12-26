import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api } from "@alchemy.run/nanocode";
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import BedrockEgress from "./fixtures/BedrockEgress.ts";
import { bedrockModel } from "./fixtures/LiveModels.ts";

// A deployed Agent whose runner holds no model key: its egress Worker reaches
// Bedrock as an IAM role that trusts that Worker's Cloudflare OIDC tokens.
// Opt in with NANOCODE_TEST_FEDERATION=1, beside the Cloudflare profile, as an
// AWS identity (`AWS_PROFILE` or `AWS_ACCESS_KEY_ID`, with `AWS_REGION`) that
// may manage IAM roles and OpenID Connect providers and whose account can
// invoke the model. The account's provider for Cloudflare's issuer is shared
// by every stack and stays after the stack is destroyed.
const gated = process.env.NANOCODE_TEST_FEDERATION !== "1" || !process.env.AWS_REGION;

const token = Redacted.make(crypto.randomUUID());
const providers = Layer.mergeAll(AWS.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const stack = Alchemy.Stack(
  "NanocodeAgentIdentity",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* BedrockEgress;
    const model = yield* bedrockModel;
    const { runner } = yield* Agent("Assistant", {
      token,
      provider: "claude",
      model,
      egress: { type: "service", worker },
      workersDev: true,
    });
    return { url: runner.url.as<string>(), egress: worker.workerName };
  }),
);

const tags = ["provider:nanocode", "provider:cloudflare", "provider:aws:bedrock", "live"];

// No `beforeAll.skipIf`: deploy only when enabled, else hand the skipped tests an empty handle.
const deployed = beforeAll(
  gated ? Effect.succeed({ url: "", egress: "" }) : Effect.andThen(destroy(stack), deploy(stack)),
  { timeout: 300_000 },
);
afterAll.skipIf(gated || !!process.env.NO_DESTROY)(destroy(stack), { timeout: 300_000 });

test.skipIf(gated)(
  "Claude on Bedrock answers a turn through a Worker that federates to an IAM role",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const session = "federated";
    const model = yield* bedrockModel;
    // A new role and its trust take a while to be assumable: each attempt is a new turn.
    const turn = Effect.fn(function* (attempt: number) {
      const request_id = "hello-" + attempt;
      yield* Api.createTurn({
        session,
        provider: "claude",
        model,
        request_id,
        prompt: "Reply with the single word: hello",
        claude_orchestration: "direct",
      });
      return yield* Api.getTurn({ session, request_id }).pipe(
        Effect.repeat({
          while: ({ status }) => ["queued", "running", "waiting"].includes(status),
          times: 8,
          schedule: Schedule.min([
            Schedule.exponential("500 millis"),
            Schedule.spaced("2 seconds"),
          ]),
        }),
      );
    });
    let attempt = 0;
    const answered = yield* Effect.suspend(() => turn(attempt++)).pipe(
      Effect.repeat({
        until: ({ status }) => status === "completed",
        times: 4,
        schedule: Schedule.spaced("5 seconds"),
      }),
      Effect.provide(Api.fromToken({ baseUrl: url, token })),
    );
    expect(answered, JSON.stringify(answered)).toMatchObject({
      status: "completed",
      ok: { message: expect.stringMatching(/hello/i) },
    });
  }),
  { timeout: 120_000, tags },
);
