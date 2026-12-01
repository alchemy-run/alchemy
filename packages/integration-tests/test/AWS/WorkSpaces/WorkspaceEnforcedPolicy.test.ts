import * as AWS from "@alchemy.run/aws";
import { WorkspaceEnforcedPolicy } from "@alchemy.run/aws/WorkSpaces";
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

class PolicyStillExists extends Data.TaggedError("PolicyStillExists")<{ id: string }> {}

const getPolicy = (policyId: string) =>
  workspaces.batchGetWorkspaceEnforcedPolicy({ PolicyIds: [policyId] }).pipe(inRegion);

const bodyOf = (policy: workspaces.WorkspaceEnforcedPolicy) =>
  typeof policy.PolicyBody === "string" ? policy.PolicyBody : Redacted.value(policy.PolicyBody);

const tagsOf = (resourceId: string) =>
  workspaces.describeTags({ ResourceId: resourceId }).pipe(
    Effect.map((r) => Object.fromEntries((r.TagList ?? []).map((tag) => [tag.Key, tag.Value]))),
    inRegion,
  );

/** Typed wait-until-gone: the batch reader must report the ID as not found. */
const assertPolicyGone = (policyId: string) =>
  getPolicy(policyId).pipe(
    Effect.flatMap((r) =>
      r.Policies.length > 0 ? Effect.fail(new PolicyStillExists({ id: policyId })) : Effect.void,
    ),
    Effect.retry({
      while: (e) => e._tag === "PolicyStillExists",
      schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]),
    }),
  );

const document = (statement: unknown[]) =>
  JSON.stringify({ Version: "2012-10-17", Statement: statement });

describe(
  "AWS.WorkSpaces.WorkspaceEnforcedPolicy",
  { tags: ["provider:aws", "provider:aws:workspaces", "live"] },
  () => {
    test.provider(
      "lifecycle: create, retag in place, replace on body, destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (props: { policyBody: string; tags: Record<string, string> }) =>
            Effect.gen(function* () {
              const policy = yield* WorkspaceEnforcedPolicy("Guardrails", {
                region,
                policyBody: props.policyBody,
                tags: props.tags,
              });
              return { policyId: policy.policyId, name: policy.name, owner: policy.owner };
            });

          const first = program({ policyBody: document([]), tags: { purpose: "alchemy-test" } });
          const created = yield* stack.deploy(first);
          expect(created.policyId).toMatch(/^wsep-/);
          expect(created.owner).toEqual("SELF");

          // Out-of-band verification via distilled.
          const observed = yield* getPolicy(created.policyId);
          expect(observed.Errors).toEqual([]);
          expect(observed.Policies[0]?.Name).toEqual(created.name);
          expect(observed.Policies[0]?.Owner).toEqual("SELF");
          expect(JSON.parse(bodyOf(observed.Policies[0]!))).toEqual(JSON.parse(document([])));
          expect(yield* tagsOf(created.policyId)).toMatchObject({
            purpose: "alchemy-test",
            "alchemy::id": "Guardrails",
          });

          // An unchanged program plans nothing.
          expect((yield* stack.plan(first)).resources.Guardrails).toMatchObject({
            action: "noop",
          });

          // Tags are the one mutable aspect: they update in place.
          const retagged = yield* stack.deploy(
            program({ policyBody: document([]), tags: { owner: "alchemy" } }),
          );
          expect(retagged.policyId).toEqual(created.policyId);
          const retaggedTags = yield* tagsOf(created.policyId);
          expect(retaggedTags).toMatchObject({ owner: "alchemy", "alchemy::id": "Guardrails" });
          expect(retaggedTags).not.toHaveProperty("purpose");

          // The API has no update operation, so a new body replaces.
          const second = program({ policyBody: "{}", tags: { owner: "alchemy" } });
          expect((yield* stack.plan(second)).resources.Guardrails).toMatchObject({
            action: "replace",
          });
          const replaced = yield* stack.deploy(second);
          expect(replaced.policyId).not.toEqual(created.policyId);
          const observedReplaced = yield* getPolicy(replaced.policyId);
          expect(JSON.parse(bodyOf(observedReplaced.Policies[0]!))).toEqual({});
          yield* assertPolicyGone(created.policyId);

          yield* stack.destroy();
          yield* assertPolicyGone(replaced.policyId);
        }),
      { timeout: 180_000 },
    );
  },
);
