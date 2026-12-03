import * as AWS from "@alchemy.run/aws";
import {
  AgentEnforcedPolicy,
  AgenticContext,
  AgenticPersonaConfiguration,
  WorkspaceEnforcedPolicy,
} from "@alchemy.run/aws/WorkSpaces";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Region as AwsRegion } from "@distilled.cloud/aws/Region";
import * as workspaces from "@distilled.cloud/aws/workspaces";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

// Agentic WorkSpaces is served in us-east-2 only for now, so the resources
// and every out-of-band call are pinned there.
const region = "us-east-2";
const inRegion = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(AwsRegion, Effect.succeed(region)));

class PersonaStillExists extends Data.TaggedError("PersonaStillExists")<{ id: string }> {}

const getPersona = (id: string) =>
  workspaces
    .batchGetAgenticPersonaConfiguration({ AgenticPersonaConfigurationIds: [id] })
    .pipe(inRegion);

/** Typed wait-until-gone: the batch reader must report the ID as not found. */
const assertPersonaGone = (id: string) =>
  getPersona(id).pipe(
    Effect.flatMap((r) =>
      r.AgenticPersonaConfigurations.length > 0
        ? Effect.fail(new PersonaStillExists({ id }))
        : Effect.void,
    ),
    Effect.retry({
      while: (e) => e._tag === "PersonaStillExists",
      schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]),
    }),
  );

describe(
  "AWS.WorkSpaces.AgenticPersonaConfiguration",
  { tags: ["provider:aws", "provider:aws:workspaces", "live"] },
  () => {
    // A persona configuration needs a model from the account's model list.
    // The list is empty until the account is set up for Agentic WorkSpaces,
    // and it can never be emptied again, so this suite does not add one. It
    // runs the lifecycle on an account that has models, and otherwise pins
    // the typed refusal:
    //   ValidationException: Your account doesn't have any models. Associate
    //   models with AssociateAccountModels, and then try again.
    test.provider(
      "lifecycle with a context and both policies, or the typed refusal without account models",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const accountModels = (yield* workspaces.listAccountModels({}).pipe(inRegion)).Models;

          const program = (props: { modelId: string; description: string }) =>
            Effect.gen(function* () {
              const steering = yield* AgenticContext("Steering", {
                region,
                contextType: "STEERING",
                targetFilePath: "alchemy-persona-steering.md",
                body: "# Steering",
              });
              const agentPolicy = yield* AgentEnforcedPolicy("AgentPolicy", {
                region,
                policy: {
                  permissionMode: "acceptEdits",
                  disallowedTools: ["PowerShell(git push *)"],
                },
              });
              const workspacePolicy = yield* WorkspaceEnforcedPolicy("WorkspacePolicy", {
                region,
                policy: { disableInternetAccess: true, deniedPaths: ["~\\.aws", "~\\.ssh"] },
              });
              const persona = yield* AgenticPersonaConfiguration("Persona", {
                region,
                description: props.description,
                modelIds: [props.modelId],
                agenticContextIds: [steering.agenticContextId],
                agentEnforcedPolicyId: agentPolicy.policyId,
                workspaceEnforcedPolicyId: workspacePolicy.policyId,
                tags: { purpose: "alchemy-test" },
              });
              return {
                personaId: persona.agenticPersonaConfigurationId,
                name: persona.name,
                agentRuntimeId: persona.agentRuntimeId,
                contextId: steering.agenticContextId,
                agentPolicyId: agentPolicy.policyId,
                workspacePolicyId: workspacePolicy.policyId,
              };
            });

          if (accountModels.length === 0) {
            const refused = yield* stack
              .deploy(program({ modelId: "anthropic.claude-haiku-5-5", description: "v1" }))
              .pipe(Effect.flip);
            expect(JSON.stringify(refused)).toContain("ValidationException");
            expect(JSON.stringify(refused)).toContain("doesn't have any models");
            // The context and policies the failed deploy created are removed.
            yield* stack.destroy();
            return;
          }

          const modelId = accountModels[0]!.ModelId;
          const first = program({ modelId, description: "v1" });
          const created = yield* stack.deploy(first);

          // Out-of-band verification via distilled.
          const observed = (yield* getPersona(created.personaId)).AgenticPersonaConfigurations[0];
          expect(observed?.Name).toEqual(created.name);
          expect(observed?.Description).toEqual("v1");
          expect(observed?.ModelIds).toEqual([modelId]);
          expect(observed?.AgenticContextIds).toEqual([created.contextId]);
          expect(observed?.AgentEnforcedPolicyId).toEqual(created.agentPolicyId);
          expect(observed?.WorkspaceEnforcedPolicyId).toEqual(created.workspacePolicyId);
          expect(observed?.AgentRuntimeId).toEqual(created.agentRuntimeId);

          // An unchanged program plans nothing.
          expect((yield* stack.plan(first)).resources.Persona).toMatchObject({ action: "noop" });

          // The API has no update operation, so a new description replaces.
          const second = program({ modelId, description: "v2" });
          expect((yield* stack.plan(second)).resources.Persona).toMatchObject({
            action: "replace",
          });
          const replaced = yield* stack.deploy(second);
          expect(replaced.personaId).not.toEqual(created.personaId);
          expect(replaced.contextId).toEqual(created.contextId);
          yield* assertPersonaGone(created.personaId);

          // Destroy removes the persona before the context and policies it uses.
          yield* stack.destroy();
          yield* assertPersonaGone(replaced.personaId);
        }),
      { timeout: 240_000 },
    );
  },
);
