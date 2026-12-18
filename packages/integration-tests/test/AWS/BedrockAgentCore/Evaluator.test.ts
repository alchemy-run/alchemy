import * as AWS from "@alchemy.run/aws";
import { BrowserProfile, Evaluator } from "@alchemy.run/aws/BedrockAgentCore";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:bedrockagentcore", "live"];

const text = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

// Ungated probes: the typed tags the read and delete paths depend on.
test.provider(
  "getEvaluator and getBrowserProfile on nonexistent ids fail with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const evaluator = yield* Effect.flip(
        control.getEvaluator({ evaluatorId: "alchemy_nonexistent_probe-0000000000" }),
      );
      expect(evaluator._tag).toBe("ResourceNotFoundException");
      const profile = yield* Effect.flip(
        control.getBrowserProfile({ profileId: "alchemy_nonexistent_probe-0000000000" }),
      );
      expect(profile._tag).toBe("ResourceNotFoundException");
    }),
  { tags },
);

test.provider(
  "an evaluator is declared, its instructions changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: { readonly looksFor: string }) =>
        Evaluator("RefundPolicy", {
          description: `Judges ${options.looksFor}.`,
          level: "TRACE",
          evaluatorConfig: {
            llmAsAJudge: {
              instructions: Redacted.make(
                `Judge whether the assistant showed ${options.looksFor}. Context: {context}. Answer: {assistant_turn}.`,
              ),
              ratingScale: {
                numerical: [
                  { value: 0, label: "No", definition: "It did not." },
                  { value: 1, label: "Yes", definition: "It did." },
                ],
              },
              modelConfig: {
                bedrockEvaluatorModelConfig: { modelId: "us.anthropic.claude-haiku-5-5" },
              },
            },
          },
          tags: { fixture: "agentcore-evaluator" },
        });

      const instructions = (evaluatorId: string) =>
        Effect.map(control.getEvaluator({ evaluatorId }), (found) =>
          text(found.evaluatorConfig.llmAsAJudge?.instructions),
        );

      const first = yield* stack.deploy(program({ looksFor: "care" }));
      expect(first.evaluatorArn).toContain(":evaluator/");
      expect(first.status).toBe("ACTIVE");
      expect(yield* instructions(first.evaluatorId)).toContain("showed care");

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program({ looksFor: "care" }));
      expect(unchanged.resources.RefundPolicy?.action).toBe("noop");

      // Other instructions are stored on the same evaluator.
      const second = yield* stack.deploy(program({ looksFor: "accuracy" }));
      expect(second.evaluatorId).toBe(first.evaluatorId);
      expect(yield* instructions(first.evaluatorId)).toContain("showed accuracy");
      expect(
        text((yield* control.getEvaluator({ evaluatorId: first.evaluatorId })).description),
      ).toBe("Judges accuracy.");

      yield* stack.destroy();
      const gone = yield* Effect.flip(control.getEvaluator({ evaluatorId: first.evaluatorId }));
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 300_000, tags },
);

test.provider(
  "a browser profile is declared, replaced when its description changes, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (description: string) =>
        BrowserProfile("Support", { description, tags: { fixture: "agentcore-profile" } });

      const first = yield* stack.deploy(program("first"));
      expect(first.profileArn).toContain(":browser-profile/");
      const stored = yield* control.getBrowserProfile({ profileId: first.profileId });
      expect(text(stored.description)).toBe("first");
      expect(stored.status).toBe("READY");

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program("first"));
      expect(unchanged.resources.Support?.action).toBe("noop");

      // A profile cannot be changed in place: another description is another profile.
      const second = yield* stack.deploy(program("second"));
      expect(second.profileId).not.toBe(first.profileId);
      expect(
        text((yield* control.getBrowserProfile({ profileId: second.profileId })).description),
      ).toBe("second");

      yield* stack.destroy();
      const live = yield* control.getBrowserProfile({ profileId: second.profileId }).pipe(
        Effect.map((found) => found.status as string),
        Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("GONE")),
      );
      expect(["GONE", "DELETED", "DELETING"]).toContain(live);
    }),
  { timeout: 300_000, tags },
);
