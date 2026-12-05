import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import HarnessFunctionLive, { HarnessFunction, HarnessUnderTest } from "./fixtures/harness-handler";

const { test } = Test.make({ providers: AWS.providers() });

const tags = [
  "provider:aws",
  "provider:aws:bedrockagentcore",
  "provider:aws:lambda",
  "provider:aws:iam",
  "live",
];

describe("AWS.BedrockAgentCore.Harness", { tags }, () => {
  // An ungated probe: the typed tag the read and delete paths depend on.
  test.provider("getHarness on a nonexistent id fails with ResourceNotFoundException", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        control.getHarness({ harnessId: "alchemy_nonexistent_probe-0000000000" }),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  );

  test.provider.skipIf(!!process.env.FAST)(
    "a harness is declared, invoked from a Function, changed in place, and deleted",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = (codeword: string) =>
          Effect.gen(function* () {
            const fn = yield* HarnessFunction;
            const harness = yield* HarnessUnderTest;
            // Callers of this endpoint stay on the first version.
            const endpoint = yield* AWS.BedrockAgentCore.HarnessEndpoint("Stable", {
              harnessId: harness.harnessId,
              targetVersion: "1",
              description: codeword,
            });
            return { url: fn.functionUrl, harness, endpoint };
          }).pipe(
            Effect.provide(HarnessFunctionLive),
            Effect.provide(
              ConfigProvider.layer(ConfigProvider.fromUnknown({ HARNESS_TEST_CODEWORD: codeword })),
            ),
          );

        const ask = Effect.fn(function* (url: string, session: string) {
          const query = new URLSearchParams({ session, text: "What is the codeword?" });
          const response = yield* HttpClient.get(`${url.replace(/\/+$/, "")}/?${query}`).pipe(
            // A fresh function URL and a fresh role both take a moment.
            Effect.flatMap((response) =>
              response.status === 200
                ? Effect.succeed(response)
                : Effect.flatMap(response.text, (body) =>
                    Effect.fail(new Error(`${response.status} ${body}`)),
                  ),
            ),
            Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 12 }),
          );
          return (yield* response.json) as unknown as {
            readonly text: string;
            readonly errors: ReadonlyArray<string>;
            readonly stop: string;
            readonly kinds: ReadonlyArray<string>;
          };
        });

        const first = yield* stack.deploy(program("PLUM-4417"));
        expect(first.harness.status).toBe("READY");
        expect(first.harness.harnessArn).toContain(":harness/");
        // Created once: what the service fills in beside the declaration
        // (a model's API format, its own memory) is not a change to converge.
        expect(first.harness.harnessVersion).toBe("1");

        // Out of band: the harness holds the model and the instructions it was given.
        const observed = (yield* control.getHarness({ harnessId: first.harness.harnessId }))
          .harness;
        expect(observed.model).toMatchObject({
          bedrockModelConfig: { modelId: "us.anthropic.claude-haiku-5-5" },
        });
        const prompt = observed.systemPrompt
          .map((block) =>
            Redacted.isRedacted(block.text) ? Redacted.value(block.text) : block.text,
          )
          .join("");
        expect(prompt).toContain("PLUM-4417");
        expect(observed.maxIterations).toBe(4);

        // The agent answers from its instructions, through the binding.
        // A session id is at least 33 characters, and is this run's own.
        const session = `harness-test-${Date.now()}`.padEnd(33, "0");
        const said = yield* ask(first.url!, session);
        expect(said.errors).toEqual([]);
        expect(said.text).toContain("PLUM-4417");
        expect(said.kinds).toContain("messageStop");

        // Unchanged, a plan has nothing to do.
        expect((yield* stack.plan(program("PLUM-4417"))).resources.Codeword?.action).toBe("noop");

        // Instructions change in place: the same harness, a new version.
        expect(first.endpoint.status).toBe("READY");
        expect(first.endpoint.liveVersion).toBe("1");

        const second = yield* stack.deploy(program("FIG-9920"));
        // The harness moved on; the endpoint was changed in place and still names the first version.
        expect(second.endpoint.harnessEndpointArn).toBe(first.endpoint.harnessEndpointArn);
        const pinned = (yield* control.getHarnessEndpoint({
          harnessId: first.harness.harnessId,
          endpointName: first.endpoint.name,
        })).endpoint;
        expect(pinned.liveVersion).toBe("1");
        expect(pinned.description).toBe("FIG-9920");
        expect(second.harness.harnessId).toBe(first.harness.harnessId);
        expect(second.harness.harnessVersion).not.toBe(first.harness.harnessVersion);
        const again = yield* ask(second.url!, `${session}-b`);
        expect(again.text).toContain("FIG-9920");

        yield* stack.destroy();
        const gone = yield* control.getHarness({ harnessId: first.harness.harnessId }).pipe(
          Effect.map(() => "exists"),
          Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("gone")),
        );
        expect(gone).toBe("gone");
      }),
    { timeout: 1_500_000 },
  );
});
