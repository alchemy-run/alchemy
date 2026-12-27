import { durableFunctionPolicyStatements } from "@alchemy.run/aws/Lambda/DurablePolicy";
import { describe, expect, it } from "@alchemy.run/test";
import * as Output from "alchemy/Output";
import { inMemoryState } from "alchemy/State/InMemoryState";
import * as Effect from "effect/Effect";

const functionArn = "arn:aws:lambda:us-east-1:123456789012:function:orders";
const qualifiedArn = `${functionArn}:*`;

interface Statement {
  Effect: string;
  Action?: string | string[];
  Resource?: string | string[];
}

type PolicyOptions = Parameters<typeof durableFunctionPolicyStatements>[1];

const actionsOf = (statement: Statement): string[] =>
  statement.Action === undefined
    ? []
    : Array.isArray(statement.Action)
      ? statement.Action
      : [statement.Action];

const resourcesOf = (statement: Statement): string[] =>
  statement.Resource === undefined
    ? []
    : Array.isArray(statement.Resource)
      ? statement.Resource
      : [statement.Resource];

const resourcesFor = (statements: Statement[], action: string): string[] => {
  const resources = statements
    .filter((statement) => actionsOf(statement).includes(action))
    .flatMap(resourcesOf);
  return Array.from(new Set(resources)).sort();
};

const allActions = (statements: Statement[]): string[] =>
  Array.from(new Set(statements.flatMap(actionsOf))).sort();

const resolveStatements = (options: PolicyOptions) =>
  Output.evaluate(durableFunctionPolicyStatements(Output.literal(functionArn), options), {}).pipe(
    Effect.provide(inMemoryState()),
    Effect.map((statements) => statements as unknown as Statement[]),
  );

describe(
  "durable function IAM policy statements",
  { tags: ["unit", "provider:aws", "provider:aws:lambda", "local"] },
  () => {
    it.effect(
      "grants the self-binding checkpoint, invoke, and manage actions on the function's ARNs",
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
        const prefix = pattern.slice(0, -1);
        expect(prefix).toBe(`${functionArn}:`);

        for (const executionArn of [
          `${functionArn}:1/durable-execution/exec/exec-id`,
          `${functionArn}:$LATEST/durable-execution/exec/exec-id`,
        ]) {
          expect(executionArn.startsWith(prefix)).toBe(true);
        }
      }),
    );
  },
);
