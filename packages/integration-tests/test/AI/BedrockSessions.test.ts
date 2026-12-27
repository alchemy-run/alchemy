import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import BedrockSessions from "./fixtures/bedrock/Worker.ts";

const providers = Layer.mergeAll(AWS.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BedrockSessionsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* BedrockSessions;
    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

interface Answer {
  readonly answers: ReadonlyArray<string>;
  readonly rounds: ReadonlyArray<{ readonly total: number; readonly cacheRead: number }>;
}

for (const harness of ["pi", "opencode"] as const) {
  describe(
    `Claude on Bedrock in a session on ${harness}`,
    { tags: ["provider:aws", "provider:cloudflare", `provider:${harness}`, "live"] },
    () => {
      for (const [api, layer] of [
        ["anthropic", "AIAWS.AnthropicModel"],
        ["converse", "AIAWS.Model"],
      ] as const) {
        test(
          `on ${layer} it calls its tools over several turns, and reads what it sent before from the cache`,
          Effect.gen(function* () {
            const { url } = yield* stack;
            // The role takes a while to be one the Worker can assume, and a turn
            // that failed is not run again: each attempt is a session of its own.
            let attempt = 0;
            const { answers, rounds } = yield* Effect.suspend(() =>
              HttpClient.post(`${url}/${harness}/${api}/try-${attempt++}`),
            ).pipe(
              Effect.flatMap((response) =>
                response.status === 200
                  ? Effect.map(response.json, (body) => body as unknown as Answer)
                  : Effect.flatMap(response.text, (text) => Effect.fail(new Error(text))),
              ),
              Effect.tapError((error) => Effect.logWarning(String(error))),
              Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 12 }),
            );

            // The tool is off by a thousand: these can only have come from it.
            expect(answers[0]).toContain("1005");
            expect(answers[1]).toContain("1050");
            // Two turns, each a call and an answer.
            expect(rounds.length).toBeGreaterThanOrEqual(4);
            const { total, cacheRead } = rounds.at(-1)!;
            expect(cacheRead / total).toBeGreaterThan(0.8);
          }),
          { timeout: 240_000 },
        );
      }
    },
  );
}
