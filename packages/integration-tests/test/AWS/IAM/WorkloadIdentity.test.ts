import * as AWS from "@alchemy.run/aws";
import { WorkloadIdentityProvider, WorkloadIdentityTemplate } from "@alchemy.run/aws/IAM";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as IAM from "@distilled.cloud/aws/iam";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

// The stage as one DNS label: every user and worktree gets domains of its own.
const domainLabel = Core.resolveStage({})
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "-")
  .slice(-40)
  .replace(/^-+|-+$/g, "");

const gone = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.map(() => "exists" as const),
    Effect.catchIf(
      (error) => error._tag === "NoSuchEntityException",
      () => Effect.succeed("gone" as const),
    ),
  );

describe(
  "AWS.IAM workload identity",
  { tags: ["provider:aws", "provider:aws:iam", "live"] },
  () => {
    // An ungated probe: the typed tag the read and delete paths depend on.
    test.provider("a provider that does not exist fails with NoSuchEntityException", () =>
      Effect.gen(function* () {
        const { Account } = yield* AWS.AWSEnvironment.current.pipe(
          Effect.map(({ accountId }) => ({ Account: accountId })),
        );
        const error = yield* Effect.flip(
          IAM.getWorkloadIdentityProvider({
            WorkloadIdentityProviderArn: `arn:aws:iam::${Account}:workload-identity-provider/alchemy-nonexistent-probe`,
          }),
        );
        expect(error._tag).toBe("NoSuchEntityException");
      }),
    );

    test.provider(
      "a provider and its templates are created, changed in place, and deleted",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          // An account's providers each have a trust domain of their own.
          const trustDomain = `iam.${domainLabel}.alchemy.test`;
          const program = (options: { readonly team: string }) =>
            Effect.gen(function* () {
              const provider = yield* WorkloadIdentityProvider("Agents", {
                description: "Agents of the workload identity test",
                trustDomain,
                tags: { team: options.team },
              });
              const perSession = yield* WorkloadIdentityTemplate("PerSession", {
                workloadIdentityProviderArn: provider.workloadIdentityProviderArn,
                definition: "bedrock-agentcore.amazonaws.com/runtime/account-provider-session:1",
                tags: { team: options.team },
              });
              const custom = yield* WorkloadIdentityTemplate("ByRuntime", {
                workloadIdentityProviderArn: provider.workloadIdentityProviderArn,
                pathPattern: "agents/{aws:WorkloadAttestation/aws/bedrock-agentcore/RuntimeName}",
                attestationPolicy: {
                  Version: "2012-10-17",
                  Statement: [
                    {
                      Effect: "Allow",
                      Principal: { Service: "bedrock-agentcore.amazonaws.com" },
                      Action: ["sts:IssueWorkloadIdentityContext"],
                    },
                  ],
                },
              });
              return { provider, perSession, custom };
            });
          const options = { team: "agents" };

          const first = yield* stack.deploy(program(options));
          expect(first.provider.workloadIdentityProviderArn).toContain(
            ":workload-identity-provider/",
          );
          expect(first.provider.scheme).toBe("SPIFFE");
          expect(first.provider.trustDomain).toBe(trustDomain);

          // A second provider on the same trust domain is refused, and says why.
          const refused = yield* stack
            .deploy(
              Effect.gen(function* () {
                yield* program(options);
                return yield* WorkloadIdentityProvider("Twin", { trustDomain });
              }),
            )
            .pipe(Effect.flip);
          expect(String((refused as { message?: unknown }).message)).toContain(trustDomain);

          // Out of band: the provider and both templates are what was asked for.
          const provider = yield* IAM.getWorkloadIdentityProvider({
            WorkloadIdentityProviderArn: first.provider.workloadIdentityProviderArn,
          });
          expect(provider.ResourceScope).toBe("ACCOUNT");
          expect(provider.Tags).toContainEqual({ Key: "team", Value: "agents" });

          const perSession = yield* IAM.getWorkloadIdentityTemplate({
            WorkloadIdentityTemplateArn: first.perSession.workloadIdentityTemplateArn,
          });
          expect(perSession.WorkloadIdentityProviderArn).toBe(
            first.provider.workloadIdentityProviderArn,
          );
          // The definition wrote the pattern, down to the session.
          expect(perSession.PathPattern).toContain("bedrock-agentcore/runtime");
          expect(first.perSession.pathPattern).toBe(perSession.PathPattern);

          const custom = yield* IAM.getWorkloadIdentityTemplate({
            WorkloadIdentityTemplateArn: first.custom.workloadIdentityTemplateArn,
          });
          expect(custom.PathPattern).toBe(
            "agents/{aws:WorkloadAttestation/aws/bedrock-agentcore/RuntimeName}",
          );

          // Nothing changed: a plan has nothing to do.
          const unchanged = yield* stack.plan(program(options));
          expect(unchanged.resources.Agents?.action).toBe("noop");
          expect(unchanged.resources.PerSession?.action).toBe("noop");
          expect(unchanged.resources.ByRuntime?.action).toBe("noop");

          // Tags change in place: the same provider and templates.
          const second = yield* stack.deploy(program({ team: "platform" }));
          expect(second.provider.providerId).toBe(first.provider.providerId);
          expect(second.custom.templateId).toBe(first.custom.templateId);
          const retagged = yield* IAM.getWorkloadIdentityProvider({
            WorkloadIdentityProviderArn: first.provider.workloadIdentityProviderArn,
          });
          expect(retagged.Tags).toContainEqual({ Key: "team", Value: "platform" });
          const policy = yield* IAM.getWorkloadIdentityTemplateAttestationPolicy({
            WorkloadIdentityTemplateArn: first.custom.workloadIdentityTemplateArn,
          });
          expect(policy.AttestationPolicy).toContain("bedrock-agentcore.amazonaws.com");

          // Deleted and made again at once: the trust domain is free the
          // moment its provider's deletion has finished.
          yield* stack.destroy();
          const again = yield* stack.deploy(program(options));
          expect(again.provider.trustDomain).toBe(trustDomain);
          expect(again.provider.providerId).not.toBe(first.provider.providerId);
          expect(
            (yield* IAM.getWorkloadIdentityTemplate({
              WorkloadIdentityTemplateArn: again.perSession.workloadIdentityTemplateArn,
            })).WorkloadIdentityProviderArn,
          ).toBe(again.provider.workloadIdentityProviderArn);

          yield* stack.destroy();

          expect(
            yield* gone(
              IAM.getWorkloadIdentityTemplate({
                WorkloadIdentityTemplateArn: first.perSession.workloadIdentityTemplateArn,
              }),
            ),
          ).toBe("gone");
          expect(
            yield* gone(
              IAM.getWorkloadIdentityProvider({
                WorkloadIdentityProviderArn: first.provider.workloadIdentityProviderArn,
              }),
            ),
          ).toBe("gone");
        }),
      { timeout: 300_000 },
    );
  },
);
