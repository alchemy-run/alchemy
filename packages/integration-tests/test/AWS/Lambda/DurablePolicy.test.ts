import type { PolicyStatement } from "@alchemy.run/aws/IAM/Policy";
import { durableFunctionPolicyStatements } from "@alchemy.run/aws/Lambda/DurablePolicy";
import { describe, expect, it } from "@alchemy.run/test";
import * as Output from "alchemy/Output";
import { inMemoryState } from "alchemy/State/InMemoryState";
import * as Effect from "effect/Effect";

const functionArn = "arn:aws:lambda:us-east-1:123456789012:function:orders";
const qualifiedArn = `${functionArn}:*`;

type PolicyOptions = Parameters<typeof durableFunctionPolicyStatements>[1];

const actionsOf = (statement: PolicyStatement): string[] => (statement.Action ?? []).map(String);

const resourcesOf = (statement: PolicyStatement): string[] =>
  statement.Resource === undefined
    ? []
    : Array.isArray(statement.Resource)
      ? statement.Resource
      : [statement.Resource];

const resourcesFor = (statements: PolicyStatement[], action: string): string[] =>
  Array.from(
    new Set(
      statements.filter((statement) => actionsOf(statement).includes(action)).flatMap(resourcesOf),
    ),
  ).sort();

const allActions = (statements: PolicyStatement[]): string[] =>
  Array.from(new Set(statements.flatMap(actionsOf))).sort();

const resolveStatements = (options: PolicyOptions) =>
  Output.evaluate(durableFunctionPolicyStatements(Output.literal(functionArn), options), {}).pipe(
    Effect.provide(inMemoryState()),
    Effect.map((statements) => statements as unknown as PolicyStatement[]),
  );

const matchesWildcard = (pattern: string, value: string): boolean => {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`).test(value);
};

describe(
  "durable function IAM policy statements",
  { tags: ["unit", "provider:aws", "provider:aws:lambda", "local"] },
  () => {
    it.effect(
      "grants the self-binding checkpoint, invoke, manage, and heartbeat actions on the function's ARNs",
      () =>
        Effect.gen(function* () {
          const statements = yield* resolveStatements({
            checkpoint: true,
            invoke: true,
            manage: true,
            heartbeat: true,
          });

          for (const statement of statements) {
            expect(statement.Effect).toBe("Allow");
            expect(actionsOf(statement).length).toBeGreaterThan(0);
            expect(resourcesOf(statement).length).toBeGreaterThan(0);
            for (const resource of resourcesOf(statement)) {
              expect(resource).not.toBe("*");
              expect([functionArn, qualifiedArn]).toContain(resource);
            }
          }

          expect(resourcesFor(statements, "lambda:CheckpointDurableExecution")).toEqual([
            qualifiedArn,
          ]);
          expect(resourcesFor(statements, "lambda:GetDurableExecutionState")).toEqual([
            qualifiedArn,
          ]);
          expect(resourcesFor(statements, "lambda:InvokeFunction")).toEqual([
            functionArn,
            qualifiedArn,
          ]);
          expect(resourcesFor(statements, "lambda:ListDurableExecutionsByFunction")).toEqual([
            functionArn,
            qualifiedArn,
          ]);
          for (const action of [
            "lambda:GetDurableExecution",
            "lambda:GetDurableExecutionHistory",
            "lambda:StopDurableExecution",
            "lambda:SendDurableExecutionCallbackSuccess",
            "lambda:SendDurableExecutionCallbackFailure",
            "lambda:SendDurableExecutionCallbackHeartbeat",
          ]) {
            expect(resourcesFor(statements, action)).toEqual([qualifiedArn]);
          }

          expect(allActions(statements)).toEqual([
            "lambda:CheckpointDurableExecution",
            "lambda:GetDurableExecution",
            "lambda:GetDurableExecutionHistory",
            "lambda:GetDurableExecutionState",
            "lambda:InvokeFunction",
            "lambda:ListDurableExecutionsByFunction",
            "lambda:SendDurableExecutionCallbackFailure",
            "lambda:SendDurableExecutionCallbackHeartbeat",
            "lambda:SendDurableExecutionCallbackSuccess",
            "lambda:StopDurableExecution",
          ]);
        }),
    );

    it.effect(
      "grants the engine caller invoke and manage actions without checkpoint or heartbeat",
      () =>
        Effect.gen(function* () {
          const statements = yield* resolveStatements({ invoke: true, manage: true });

          for (const statement of statements) {
            expect(statement.Effect).toBe("Allow");
            expect(actionsOf(statement).length).toBeGreaterThan(0);
            expect(resourcesOf(statement).length).toBeGreaterThan(0);
            for (const resource of resourcesOf(statement)) {
              expect(resource).not.toBe("*");
              expect([functionArn, qualifiedArn]).toContain(resource);
            }
          }

          expect(resourcesFor(statements, "lambda:InvokeFunction")).toEqual([
            functionArn,
            qualifiedArn,
          ]);
          expect(resourcesFor(statements, "lambda:ListDurableExecutionsByFunction")).toEqual([
            functionArn,
            qualifiedArn,
          ]);
          for (const action of [
            "lambda:GetDurableExecution",
            "lambda:GetDurableExecutionHistory",
            "lambda:StopDurableExecution",
            "lambda:SendDurableExecutionCallbackSuccess",
            "lambda:SendDurableExecutionCallbackFailure",
          ]) {
            expect(resourcesFor(statements, action)).toEqual([qualifiedArn]);
          }

          const actions = allActions(statements);
          expect(actions).toEqual([
            "lambda:GetDurableExecution",
            "lambda:GetDurableExecutionHistory",
            "lambda:InvokeFunction",
            "lambda:ListDurableExecutionsByFunction",
            "lambda:SendDurableExecutionCallbackFailure",
            "lambda:SendDurableExecutionCallbackSuccess",
            "lambda:StopDurableExecution",
          ]);
          expect(actions).not.toContain("lambda:CheckpointDurableExecution");
          expect(actions).not.toContain("lambda:GetDurableExecutionState");
          expect(actions).not.toContain("lambda:SendDurableExecutionCallbackHeartbeat");
        }),
    );

    it.effect("grants only the permission groups whose flags are set", () =>
      Effect.gen(function* () {
        expect(yield* resolveStatements({})).toEqual([]);
        expect(yield* resolveStatements({ heartbeat: true })).toEqual([]);

        const checkpoint = yield* resolveStatements({ checkpoint: true });
        expect(allActions(checkpoint)).toEqual([
          "lambda:CheckpointDurableExecution",
          "lambda:GetDurableExecutionState",
        ]);
        expect(resourcesFor(checkpoint, "lambda:CheckpointDurableExecution")).toEqual([
          qualifiedArn,
        ]);

        const invoke = yield* resolveStatements({ invoke: true });
        expect(allActions(invoke)).toEqual(["lambda:InvokeFunction"]);
        expect(resourcesFor(invoke, "lambda:InvokeFunction")).toEqual([functionArn, qualifiedArn]);

        const manage = yield* resolveStatements({ manage: true });
        expect(allActions(manage)).toEqual([
          "lambda:GetDurableExecution",
          "lambda:GetDurableExecutionHistory",
          "lambda:ListDurableExecutionsByFunction",
          "lambda:SendDurableExecutionCallbackFailure",
          "lambda:SendDurableExecutionCallbackSuccess",
          "lambda:StopDurableExecution",
        ]);
        expect(resourcesFor(manage, "lambda:ListDurableExecutionsByFunction")).toEqual([
          functionArn,
          qualifiedArn,
        ]);
        expect(resourcesFor(manage, "lambda:GetDurableExecution")).toEqual([qualifiedArn]);

        const heartbeat = yield* resolveStatements({ manage: true, heartbeat: true });
        expect(allActions(heartbeat)).toContain("lambda:SendDurableExecutionCallbackHeartbeat");
        expect(resourcesFor(heartbeat, "lambda:SendDurableExecutionCallbackHeartbeat")).toEqual([
          qualifiedArn,
        ]);
      }),
    );

    it.effect("the qualified ARN pattern covers versioned and $LATEST durable execution ARNs", () =>
      Effect.gen(function* () {
        const statements = yield* resolveStatements({
          checkpoint: true,
          invoke: true,
          manage: true,
          heartbeat: true,
        });
        const [pattern] = resourcesFor(statements, "lambda:CheckpointDurableExecution");
        expect(pattern).toBe(qualifiedArn);

        const versioned = `${functionArn}:1/durable-execution/exec/exec-id`;
        const latest = `${functionArn}:$LATEST/durable-execution/exec/exec-id`;
        const otherFunction =
          "arn:aws:lambda:us-east-1:123456789012:function:billing:1/durable-execution/exec/exec-id";
        expect(matchesWildcard(pattern, versioned)).toBe(true);
        expect(matchesWildcard(pattern, latest)).toBe(true);
        expect(matchesWildcard(functionArn, versioned)).toBe(false);
        expect(matchesWildcard(pattern, otherFunction)).toBe(false);
      }),
    );
  },
);
