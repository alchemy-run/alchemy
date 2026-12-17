import * as AWS from "@alchemy.run/aws";
import { AgenticContext } from "@alchemy.run/aws/WorkSpaces";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Region as AwsRegion } from "@distilled.cloud/aws/Region";
import * as workspaces from "@distilled.cloud/aws/workspaces";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

// Agentic WorkSpaces is served in us-east-2 only for now, so the resources
// and every out-of-band call are pinned there.
const region = "us-east-2";
const inRegion = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(AwsRegion, Effect.succeed(region)));

class ContextStillExists extends Data.TaggedError("ContextStillExists")<{ id: string }> {}

const getContext = (agenticContextId: string) =>
  workspaces.getAgenticContext({ AgenticContextId: agenticContextId }).pipe(
    Effect.map((r) => r.AgenticContext),
    inRegion,
  );

const bodyOf = (context: workspaces.AgenticContext) =>
  context.ContextBody === undefined || typeof context.ContextBody === "string"
    ? context.ContextBody
    : Redacted.value(context.ContextBody);

const tagsOf = (resourceId: string) =>
  workspaces.describeTags({ ResourceId: resourceId }).pipe(
    Effect.map((r) => Object.fromEntries((r.TagList ?? []).map((tag) => [tag.Key, tag.Value]))),
    inRegion,
  );

/** Typed wait-until-gone: getAgenticContext must settle on not-found. */
const assertContextGone = (agenticContextId: string) =>
  getContext(agenticContextId).pipe(
    Effect.flatMap(() => Effect.fail(new ContextStillExists({ id: agenticContextId }))),
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "ContextStillExists",
      schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]),
    }),
  );

describe(
  "AWS.WorkSpaces.AgenticContext",
  { tags: ["provider:aws", "provider:aws:workspaces", "live"] },
  () => {
    test.provider(
      "lifecycle: create, retag in place, replace on body, destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (props: { body: string; tags: Record<string, string> }) =>
            Effect.gen(function* () {
              const context = yield* AgenticContext("Steering", {
                region,
                contextType: "STEERING",
                description: "alchemy agentic context lifecycle test",
                targetFilePath: "alchemy-steering.md",
                body: Redacted.make(props.body),
                tags: props.tags,
              });
              return {
                agenticContextId: context.agenticContextId,
                name: context.name,
                region: context.region,
              };
            });

          const first = program({ body: "# Steering\n\nv1", tags: { purpose: "alchemy-test" } });
          const created = yield* stack.deploy(first);
          expect(created.agenticContextId).toMatch(/^wsactx-/);
          expect(created.region).toEqual(region);

          // Out-of-band verification via distilled.
          const observed = yield* getContext(created.agenticContextId);
          expect(observed.Name).toEqual(created.name);
          expect(observed.ContextType).toEqual("STEERING");
          expect(observed.Description).toEqual("alchemy agentic context lifecycle test");
          expect(observed.TargetFilePath).toEqual("alchemy-steering.md");
          expect(bodyOf(observed)).toEqual("# Steering\n\nv1");
          expect(yield* tagsOf(created.agenticContextId)).toMatchObject({
            purpose: "alchemy-test",
            "alchemy::id": "Steering",
          });

          // An unchanged program plans nothing.
          expect((yield* stack.plan(first)).resources.Steering).toMatchObject({ action: "noop" });

          // Tags are the one mutable aspect: they update in place.
          const retagged = yield* stack.deploy(
            program({ body: "# Steering\n\nv1", tags: { owner: "alchemy" } }),
          );
          expect(retagged.agenticContextId).toEqual(created.agenticContextId);
          const retaggedTags = yield* tagsOf(created.agenticContextId);
          expect(retaggedTags).toMatchObject({ owner: "alchemy", "alchemy::id": "Steering" });
          expect(retaggedTags).not.toHaveProperty("purpose");

          // The API has no update operation, so a new body replaces.
          const second = program({ body: "# Steering\n\nv2", tags: { owner: "alchemy" } });
          expect((yield* stack.plan(second)).resources.Steering).toMatchObject({
            action: "replace",
          });
          const replaced = yield* stack.deploy(second);
          expect(replaced.agenticContextId).not.toEqual(created.agenticContextId);
          expect(bodyOf(yield* getContext(replaced.agenticContextId))).toEqual("# Steering\n\nv2");
          yield* assertContextGone(created.agenticContextId);

          yield* stack.destroy();
          yield* assertContextGone(replaced.agenticContextId);
        }),
      { timeout: 180_000 },
    );

    test.provider(
      "an explicitly named context is deleted before its replacement is created",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          // Names are unique per account, so derive one from the stage.
          const name = `named-${stack.stage}`.replaceAll("_", "-").slice(0, 64);

          const program = (contextType: "SKILL" | "WORKFLOW") =>
            Effect.gen(function* () {
              const context = yield* AgenticContext("Named", {
                region,
                name,
                contextType,
                targetFilePath: "alchemy-named.md",
                body: Redacted.make("# Named"),
              });
              return { agenticContextId: context.agenticContextId, name: context.name };
            });

          const created = yield* stack.deploy(program("SKILL"));
          expect(created.name).toEqual(name);

          const replaced = yield* stack.deploy(program("WORKFLOW"));
          expect(replaced.name).toEqual(name);
          expect(replaced.agenticContextId).not.toEqual(created.agenticContextId);
          expect((yield* getContext(replaced.agenticContextId)).ContextType).toEqual("WORKFLOW");
          yield* assertContextGone(created.agenticContextId);

          yield* stack.destroy();
          yield* assertContextGone(replaced.agenticContextId);
        }),
      { timeout: 180_000 },
    );
  },
);
