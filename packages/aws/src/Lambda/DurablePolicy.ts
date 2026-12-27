import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import type { PolicyStatement } from "../IAM/Policy.ts";

/**
 * Shared IAM policy statements for the Lambda durable bindings.
 *
 * NOT exported from `index.ts` — the bindings and their unit test import it
 * directly.
 */

/**
 * Which durable-function permissions to include in a policy. Every flag is
 * opt-in so a caller grants only the permission groups it needs.
 */
export interface DurableFunctionPolicyOptions {
  /** Checkpoint/replay protocol driven by the Durable Execution SDK inside the handler. */
  readonly checkpoint?: boolean;
  /** Start executions and chained self-invokes. */
  readonly invoke?: boolean;
  /** Read, list, stop, and signal durable executions. */
  readonly manage?: boolean;
  /**
   * Send callback heartbeats (requires `manage: true`; host handle only; the
   * engine never calls it).
   */
  readonly heartbeat?: boolean;
}

/**
 * Build the IAM policy statements a Lambda durable function (or an engine
 * invoking one) needs, scoped to that function instead of `Resource: "*"`.
 *
 * Durable execution ARNs are
 * `arn:aws:lambda:<region>:<account>:function:<name>:<qualifier>/durable-execution/...`
 * where the qualifier is a version number or `$LATEST` — never an alias. The
 * unqualified function ARN never matches them, while `${functionArn}:*`
 * matches every version and `$LATEST`. `InvokeFunction` and
 * `ListDurableExecutionsByFunction` authorize against the function ARN from
 * the request, so they are granted on both the unqualified and qualified ARNs.
 */
export const durableFunctionPolicyStatements = (
  functionArn: Output.Output<string, never>,
  options: DurableFunctionPolicyOptions,
): Input<PolicyStatement>[] => {
  const qualifiedArn = Output.interpolate`${functionArn}:*`;
  const statements: Input<PolicyStatement>[] = [];
  if (options.checkpoint) {
    statements.push({
      Effect: "Allow",
      Action: ["lambda:CheckpointDurableExecution", "lambda:GetDurableExecutionState"],
      Resource: [qualifiedArn],
    });
  }
  if (options.invoke) {
    statements.push({
      Effect: "Allow",
      Action: ["lambda:InvokeFunction"],
      Resource: [functionArn, qualifiedArn],
    });
  }
  if (options.manage) {
    statements.push({
      Effect: "Allow",
      Action: [
        "lambda:GetDurableExecution",
        "lambda:GetDurableExecutionHistory",
        "lambda:StopDurableExecution",
        "lambda:SendDurableExecutionCallbackSuccess",
        "lambda:SendDurableExecutionCallbackFailure",
        ...(options.heartbeat ? ["lambda:SendDurableExecutionCallbackHeartbeat"] : []),
      ],
      Resource: [qualifiedArn],
    });
    statements.push({
      Effect: "Allow",
      Action: ["lambda:ListDurableExecutionsByFunction"],
      Resource: [functionArn, qualifiedArn],
    });
  }
  return statements;
};
