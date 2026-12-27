import * as AWS from "@alchemy.run/aws";
import { encodeDurableEnvelope } from "@alchemy.run/aws/Lambda/DurableBridge";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as iam from "@distilled.cloud/aws/iam";
import * as Lambda from "@distilled.cloud/aws/lambda";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { driftActions, repairDrift } from "../drift.ts";
import DurableFlowLive, { DurableFlow } from "./fixtures/durable-handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "LambdaDurable");

interface InlinePolicyStatement {
  Effect: string;
  Action?: string | string[];
  Resource?: string | string[];
}

const inlinePolicyStatements = (roleName: string) =>
  Effect.gen(function* () {
    const { PolicyNames } = yield* iam.listRolePolicies({ RoleName: roleName });
    const policies = yield* Effect.forEach(
      PolicyNames.filter((name) => name !== "AlchemyDenyLogGroupCreate"),
      (PolicyName) => iam.getRolePolicy({ RoleName: roleName, PolicyName }),
    );
    return policies.flatMap((policy) => {
      const parsed = JSON.parse(decodeURIComponent(policy.PolicyDocument)) as {
        Statement?: InlinePolicyStatement | InlinePolicyStatement[];
      };
      return parsed.Statement === undefined
        ? []
        : Array.isArray(parsed.Statement)
          ? parsed.Statement
          : [parsed.Statement];
    });
  });

const durableGrants = (statements: InlinePolicyStatement[], actions: ReadonlySet<string>) =>
  statements
    .filter((statement) => statement.Effect === "Allow")
    .flatMap((statement) => {
      const statementActions =
        typeof statement.Action === "string" ? [statement.Action] : (statement.Action ?? []);
      const statementResources =
        typeof statement.Resource === "string" ? [statement.Resource] : (statement.Resource ?? []);
      return statementActions
        .filter((action) => actions.has(action))
        .flatMap((action) => statementResources.map((resource) => ({ action, resource })));
    });

describe(
  "Lambda DurableFunction",
  { tags: ["provider:aws", "provider:aws:lambda", "live"] },
  () => {
    // Ungated typed-error probe: proves the durable-execution management API is
    // reachable in this region and that its errors are typed tags in the
    // distilled union — at near-zero cost, forever.
    test.provider(
      "durable management API returns typed errors",
      (_stack) =>
        Effect.gen(function* () {
          const result = yield* Effect.result(
            Lambda.listDurableExecutionsByFunction({
              FunctionName: "alchemy-durable-probe-nonexistent",
            }),
          );
          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            expect(result.failure._tag).toBe("ResourceNotFoundException");
          }
        }),
      { timeout: 30_000 },
    );

    // Full lifecycle: a real deploy (bundling + vendoring the Durable Execution
    // SDK + waiting out IAM role propagation) plus a live durable execution with
    // a suspend/resume.
    describe("lifecycle", () => {
      let functionName: string;
      let functionArn: string;
      let roleName: string;
      let qualifier: string;

      beforeAll(
        Effect.gen(function* () {
          yield* Effect.logInfo("Durable test setup: destroying previous stack");
          yield* sharedStack.destroy();
          yield* Effect.logInfo("Durable test setup: deploying the DurableFunction");
          const outputs = yield* sharedStack.deploy(
            Effect.gen(function* () {
              const flow = yield* DurableFlow;
              const version = yield* AWS.Lambda.Version("DurableFlowVersion", {
                function: flow.function,
              });
              const live = yield* AWS.Lambda.Alias("DurableFlowLive", {
                version,
                aliasName: "live",
              });
              return {
                functionName: flow.functionName,
                functionArn: flow.functionArn,
                roleName: flow.function.roleName,
                qualifier: live.aliasName,
              };
            }).pipe(Effect.provide(DurableFlowLive)),
          );
          functionName = outputs.functionName;
          functionArn = outputs.functionArn;
          roleName = outputs.roleName;
          qualifier = outputs.qualifier;
          expect(functionName).toBeTruthy();
          expect(functionArn).toBeTruthy();
          expect(roleName).toBeTruthy();
          expect(qualifier).toBe("live");
        }),
        // ~35s in isolation, but the deploy bundles + npm-vendors the Durable
        // Execution SDK in-process; under full-suite CPU saturation the
        // reconcile alone has been observed to exceed 420s.
        { timeout: 600_000 },
      );

      afterAll(sharedStack.destroy(), { timeout: 120_000 });

      test.provider(
        "runs a 2-step + sleep orchestration to completion",
        (_stack) =>
          Effect.gen(function* () {
            // Start: async Invoke with the alchemy envelope and an idempotent
            // execution name (safe to re-run — same name + same payload
            // reattaches to the existing execution).
            const started = yield* Lambda.invoke({
              FunctionName: functionName,
              Qualifier: qualifier,
              InvocationType: "Event",
              DurableExecutionName: "durable-test-flow-2",
              Payload: encodeDurableEnvelope("DurableFlow", { orderId: "order-1" }),
            });
            expect(started.StatusCode).toBe(202);

            // Resolve the execution ARN — from the Invoke response when
            // present, otherwise via the list API (bounded).
            const executionArn = started.DurableExecutionArn
              ? started.DurableExecutionArn
              : yield* Lambda.listDurableExecutionsByFunction({
                  FunctionName: functionName,
                  DurableExecutionName: "durable-test-flow-2",
                }).pipe(
                  Effect.map((r) => r.DurableExecutions?.[0]?.DurableExecutionArn),
                  Effect.repeat({
                    schedule: Schedule.spaced("2 seconds"),
                    until: (arn) => arn !== undefined,
                    times: 10,
                  }),
                  Effect.map((arn) => arn!),
                );

            // The flow sleeps 5s mid-way (a real suspend/resume), so poll the
            // execution to a terminal state with a bounded schedule.
            const execution = yield* Lambda.getDurableExecution({
              DurableExecutionArn: executionArn,
            }).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("3 seconds"),
                until: (r) => r.Status !== "RUNNING",
                times: 30,
              }),
            );

            expect(execution.Status).toBe("SUCCEEDED");
            const result = JSON.parse(execution.Result?.pipe(Redacted.value) ?? "{}");
            expect(result).toEqual({
              orderId: "order-1",
              reserved: true,
              total: 42,
              runtime: "AWS.Lambda.Function",
            });
          }),
        { timeout: 150_000 },
      );

      test.provider(
        "self-binding grants durable actions only on the function's ARNs",
        (_stack) =>
          Effect.gen(function* () {
            const qualifiedArn = `${functionArn}:*`;
            const durableActions = new Set([
              "lambda:CheckpointDurableExecution",
              "lambda:GetDurableExecutionState",
              "lambda:InvokeFunction",
              "lambda:ListDurableExecutionsByFunction",
              "lambda:GetDurableExecution",
              "lambda:GetDurableExecutionHistory",
              "lambda:StopDurableExecution",
              "lambda:SendDurableExecutionCallbackSuccess",
              "lambda:SendDurableExecutionCallbackFailure",
              "lambda:SendDurableExecutionCallbackHeartbeat",
            ]);
            const grants = durableGrants(yield* inlinePolicyStatements(roleName), durableActions);
            const resourcesOf = (action: string) =>
              Array.from(
                new Set(
                  grants.filter((grant) => grant.action === action).map((grant) => grant.resource),
                ),
              ).sort();

            expect(grants.every((grant) => grant.resource !== "*")).toBe(true);
            for (const action of [
              "lambda:CheckpointDurableExecution",
              "lambda:GetDurableExecutionState",
              "lambda:GetDurableExecution",
              "lambda:GetDurableExecutionHistory",
              "lambda:StopDurableExecution",
              "lambda:SendDurableExecutionCallbackSuccess",
              "lambda:SendDurableExecutionCallbackFailure",
              "lambda:SendDurableExecutionCallbackHeartbeat",
            ]) {
              expect(resourcesOf(action)).toEqual([qualifiedArn]);
            }
            for (const action of [
              "lambda:InvokeFunction",
              "lambda:ListDurableExecutionsByFunction",
            ]) {
              expect(resourcesOf(action)).toEqual([functionArn, qualifiedArn].sort());
            }
          }),
        { timeout: 30_000 },
      );
    });
  },
);

// #2688: the durable execution timeout and history retention are managed
// settings, so `read` must observe them.
test.provider(
  "drift detects and repairs out-of-band durable config",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { functionName } = yield* stack.deploy(
        Effect.gen(function* () {
          const flow = yield* DurableFlow;
          return { functionName: flow.functionName };
        }).pipe(Effect.provide(DurableFlowLive)),
      );
      const allUnchanged = (actions: Record<string, string | undefined>) =>
        Object.values(actions).every((action) => action === "unchanged");
      expect(allUnchanged(yield* driftActions(stack))).toBe(true);

      const config = yield* Lambda.getFunctionConfiguration({ FunctionName: functionName });
      yield* Lambda.updateFunctionConfiguration({
        FunctionName: functionName,
        DurableConfig: { ...config.DurableConfig, RetentionPeriodInDays: 7 },
      }).pipe(
        Effect.retry({
          while: (e) => e._tag === "ResourceConflictException",
          schedule: Schedule.spaced("2 seconds"),
          times: 15,
        }),
      );

      const drifted = yield* driftActions(stack).pipe(
        Effect.repeat({
          until: (actions) => Object.values(actions).includes("drifted"),
          schedule: Schedule.spaced("2 seconds"),
          times: 15,
        }),
      );
      expect(Object.values(drifted)).toContain("drifted");

      yield* repairDrift(stack);
      expect(allUnchanged(yield* driftActions(stack))).toBe(true);
      const restored = yield* Lambda.getFunctionConfiguration({ FunctionName: functionName });
      expect(restored.DurableConfig?.RetentionPeriodInDays).toBe(1);

      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:lambda", "live"], timeout: 600_000 },
);
