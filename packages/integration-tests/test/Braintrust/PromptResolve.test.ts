import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Prompts from "@distilled.cloud/braintrust/prompts";
import * as Output from "alchemy/Output";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { logLevel, testName } from "./helpers.ts";

const { test } = Test.make({ providers: Braintrust.providers() });

const Owner = Effect.gen(function* () {
  const stage = yield* Stage;
  return yield* Braintrust.Project("ResolveOwner", { name: testName("resolve-owner", stage) });
});

const Prompt = Effect.gen(function* () {
  const project = yield* Owner;
  return yield* Braintrust.Prompt("ResolvePrompt", {
    project_id: project.id,
    name: "Resolve prompt",
    slug: "resolve-prompt",
    prompt_data: {
      prompt: { type: "chat", messages: [{ role: "system", content: "Answer briefly." }] },
    },
  });
});

const Other = Effect.gen(function* () {
  const stage = yield* Stage;
  return yield* Braintrust.Project("ResolveOther", { name: testName("resolve-other", stage) });
});

test.provider(
  "a prompt resolves at deploy, and a prompt from another project fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      yield* Effect.gen(function* () {
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const owner = yield* Owner;
            const prompt = yield* Prompt;
            const resolved = Braintrust.Prompts.resolve(Braintrust.Project.external(owner.id), {
              prompt_id: prompt.id,
            }).pipe(Output.map((p) => ({ id: p.id, slug: p.slug, projectId: p.project_id })));
            return { owner, prompt, resolved };
          }),
        );
        expect(deployed.resolved).toEqual({
          id: deployed.prompt.id,
          slug: "resolve-prompt",
          projectId: deployed.owner.id,
        });
        const live = yield* Prompts.getPromptByPromptId({ prompt_id: deployed.prompt.id });
        expect(live.project_id).toBe(deployed.owner.id);

        const mismatch = yield* stack
          .deploy(
            Effect.gen(function* () {
              yield* Owner;
              const prompt = yield* Prompt;
              const other = yield* Other;
              return {
                resolved: Braintrust.Prompts.resolve(Braintrust.Project.external(other.id), {
                  prompt_id: prompt.id,
                }),
              };
            }),
          )
          .pipe(Effect.exit);
        expect(mismatch._tag).toBe("Failure");
        if (mismatch._tag === "Failure") {
          expect(Cause.pretty(mismatch.cause)).toContain("PromptMismatch");
        }

        yield* stack.destroy();
        expect(
          yield* Prompts.getPromptByPromptId({ prompt_id: deployed.prompt.id }).pipe(
            Effect.as(false),
            Effect.catchTag(["ResourceInaccessible", "NotFound", "BadRequest"], () =>
              Effect.succeed(true),
            ),
          ),
        ).toBe(true);
      }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)));
    }).pipe(logLevel),
  { tags: ["provider:braintrust", "provider:braintrust:prompts", "live"], timeout: 120_000 },
);
